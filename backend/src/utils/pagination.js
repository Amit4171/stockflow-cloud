// Page/limit parsing and a helper that returns { items, total, page, pages }.

const MAX_PAGE_SIZE = 100;

function pageOptions(query = {}) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const limit = Math.min(MAX_PAGE_SIZE, Math.max(1, Number.parseInt(query.limit, 10) || 20));
  return { page, limit, skip: (page - 1) * limit };
}

async function paginate(model, filter, query, { sort = { createdAt: -1 }, populate, select, lean = true } = {}) {
  const { page, limit, skip } = pageOptions(query);

  let finder = model.find(filter).sort(sort).skip(skip).limit(limit);
  if (select) finder = finder.select(select);
  if (populate) finder = finder.populate(populate);
  if (lean) finder = finder.lean();

  const [data, total] = await Promise.all([finder, model.countDocuments(filter)]);

  return {
    data,
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  };
}

module.exports = { MAX_PAGE_SIZE, pageOptions, paginate };
