// HTTP layer for stock files (CSV / Excel) and channel stock shares.
//
// The upload is sent as the raw file body (Content-Type
// application/octet-stream) with the file name in an X-File-Name header.
// That keeps us free of multipart parsing libraries; the bytes go straight
// to the upload checks in security/uploads.js.

const imports = require('../inventory/importService');
const { distribution, channelStock } = require('../inventory/availabilityService');
const { ChannelAllocation } = require('../models');
const audit = require('../services/auditService');
const { assertUnitAccess, unitScope } = require('../services/accessService');
const AppError = require('../utils/AppError');

const fileNameFrom = (req) => {
  try {
    return decodeURIComponent(String(req.get('x-file-name') || 'upload.csv'));
  } catch {
    return 'upload.csv';
  }
};

// Which units' stock to count: the one asked for, or every unit the user may
// see (summed, so each SKU appears once).
function unitsFor(req) {
  const { unit } = req.valid.query;
  if (unit) {
    assertUnitAccess(req.user, unit);
    return unit;
  }
  return unitScope(req.user)?.unit?.$in;
}

module.exports = {
  upload: async (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw AppError.badRequest('Send the file itself as the request body', 'FILE_EMPTY');
    const data = await imports.createImport({ buffer: req.body, originalName: fileNameFrom(req), unit: req.valid.query.unit }, req.user);
    res.status(201).json({ data });
  },
  list: async (req, res) => res.json(await imports.listImports(req.valid.query, req.user)),
  get: async (req, res) => res.json({ data: await imports.getImport(req.valid.params.id, req.user) }),
  rows: async (req, res) => res.json(await imports.listRows(req.valid.params.id, req.valid.query, req.user)),
  preview: async (req, res) => res.json({ data: await imports.preview(req.valid.params.id, req.valid.body, req.user) }),
  confirm: async (req, res) => res.json({ data: await imports.confirm(req.valid.params.id, req.valid.body, req.user) }),
  review: async (req, res) => res.json(await imports.review(req.valid.params.id, req.valid.body.decisions, req.user)),
  cancel: async (req, res) => res.json({ data: await imports.cancel(req.valid.params.id, req.user) }),
  problems: async (req, res) => {
    const { fileName, content } = await imports.problemReport(req.valid.params.id, req.user);
    res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="${fileName}"`).send(`\ufeff${content}`);
  },
  template: (_req, res) => {
    res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="stockflow-stock-template.csv"').send(`\ufeff${imports.template()}`);
  },

  distribution: async (req, res) => {
    const { channel, sku } = req.valid.query;
    const unit = unitsFor(req);
    const rows = channel ? await channelStock({ channel, unit, sku }) : await distribution({ unit, sku });
    res.json({ data: rows });
  },
  setAllocation: async (req, res) => {
    const { sku, channel, mode, value, note } = req.valid.body;
    const key = sku.toUpperCase();
    const before = await ChannelAllocation.findOne({ sku: key, channel }).lean();
    let after = null;
    if (mode === 'all') await ChannelAllocation.deleteOne({ sku: key, channel });
    else {
      after = await ChannelAllocation.findOneAndUpdate(
        { sku: key, channel },
        { $set: { mode, value: mode === 'off' ? 0 : value, note, updatedBy: req.user._id } },
        { upsert: true, new: true, runValidators: true },
      ).lean();
    }
    await audit.record({
      user: req.user, action: 'channels.allocation', entity: 'ChannelAllocation', entityId: after?._id ?? before?._id,
      summary: `${key} on ${channel}: ${mode === 'all' ? 'all sellable stock' : mode === 'off' ? 'not offered' : mode === 'percent' ? `${value}% of sellable` : `at most ${value}`}`,
      metadata: { before: before && { mode: before.mode, value: before.value }, after: after && { mode: after.mode, value: after.value } },
    });
    res.json({ data: after });
  },
};
