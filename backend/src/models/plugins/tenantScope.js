// Tenant isolation, enforced at the database layer.
// Adds `tenant` to a schema and automatically filters every find/update/
// delete/aggregate by the company of the current request. Without this, one
// customer could read another's data - do not remove it from a model.

const mongoose = require('mongoose');

const { Schema } = mongoose;
const { currentTenant, isSystem } = require('../../security/tenantContext');

// Query operations that take a filter. estimatedDocumentCount is left out on
// purpose: it can't be filtered and we only use it for "is the database empty".
const FILTERED_OPS = [
  'countDocuments', 'deleteMany', 'deleteOne', 'distinct', 'find', 'findOne',
  'findOneAndDelete', 'findOneAndReplace', 'findOneAndUpdate', 'replaceOne', 'updateMany', 'updateOne',
];

function tenantOrThrow(modelName) {
  const tenant = currentTenant();
  if (!tenant) {
    throw new Error(`${modelName} was used without a tenant context. Wrap the call in withTenant() or runAsSystem().`);
  }
  return tenant;
}

// Adds a `tenant` field to the schema and scopes every read and write to the
// company in the current request. Upserts pick the tenant up from the filter.
function tenantScope(schema) {
  schema.add({ tenant: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, immutable: true, index: true } });

  schema.pre(FILTERED_OPS, function scopeQuery() {
    const tenant = tenantOrThrow(this.model.modelName);
    if (!isSystem(tenant)) this.where({ tenant });
  });

  schema.pre('aggregate', function scopePipeline() {
    const tenant = tenantOrThrow(this.model().modelName);
    if (isSystem(tenant)) return;
    const pipeline = this.pipeline();
    scopeJoins(pipeline, tenant);
    pipeline.unshift({ $match: { tenant } });
  });

  // bulkWrite skips query middleware, so each operation is scoped here.
  schema.pre('bulkWrite', function scopeBulk(next, ops) {
    try {
      const tenant = tenantOrThrow(this.modelName);
      if (!isSystem(tenant)) {
        for (const op of ops) {
          const [kind, body] = Object.entries(op)[0];
          if (kind === 'insertOne') stampOne(body.document, tenant);
          else if (kind === 'replaceOne') { body.filter = { ...body.filter, tenant }; stampOne(body.replacement, tenant); }
          else body.filter = { ...body.filter, tenant };
        }
      }
      next();
    } catch (err) {
      next(err);
    }
  });

  schema.pre('validate', function stampTenant() {
    const tenant = tenantOrThrow(this.constructor.modelName);
    if (isSystem(tenant)) return; // system code sets tenant explicitly; `required` catches a miss
    if (!this.tenant) this.tenant = tenant;
    else if (!this.tenant.equals(tenant)) throw new Error('Refusing to write a record that belongs to another company');
  });

  schema.pre('insertMany', function stampMany(next, docs) {
    try {
      const tenant = tenantOrThrow(this.modelName);
      if (!isSystem(tenant)) {
        for (const doc of [].concat(docs)) stampOne(doc, tenant);
      }
      next();
    } catch (err) {
      next(err);
    }
  });

  schema.$tenantScoped = true;
}

// Fills in the tenant on a new record, or refuses one for another company.
function stampOne(doc, tenant) {
  if (!doc.tenant) doc.tenant = tenant;
  else if (String(doc.tenant) !== String(tenant)) throw new Error('Refusing to write a record that belongs to another company');
}

// Collections whose models use this plugin, e.g. 'products'. Built lazily
// because models register after this file loads.
function scopedCollections() {
  return new Set(Object.values(mongoose.models).filter((m) => m.schema.$tenantScoped).map((m) => m.collection.collectionName));
}

// The $match added above only limits the first collection. Joins ($lookup,
// $unionWith, $graphLookup) read other collections, so they get the same
// company filter. Today every join follows an id that was already checked on
// write, so this is a second lock on the door, not the only one.
function scopeJoins(pipeline, tenant) {
  const scoped = scopedCollections();
  for (const stage of pipeline) {
    if (stage.$lookup && scoped.has(stage.$lookup.from)) {
      stage.$lookup.pipeline = [{ $match: { tenant } }, ...(stage.$lookup.pipeline || [])];
      if (stage.$lookup.pipeline.length > 1) scopeJoins(stage.$lookup.pipeline.slice(1), tenant);
    }
    if (stage.$unionWith) {
      const u = typeof stage.$unionWith === 'string' ? { coll: stage.$unionWith } : stage.$unionWith;
      if (scoped.has(u.coll)) stage.$unionWith = { ...u, pipeline: [{ $match: { tenant } }, ...(u.pipeline || [])] };
    }
    if (stage.$graphLookup && scoped.has(stage.$graphLookup.from)) {
      stage.$graphLookup.restrictSearchWithMatch = { ...(stage.$graphLookup.restrictSearchWithMatch || {}), tenant };
    }
    if (stage.$facet) for (const sub of Object.values(stage.$facet)) scopeJoins(sub, tenant);
  }
}

module.exports = tenantScope;
