// Runs Zod schemas against params, query and body before a controller sees
// them, so controllers and services can trust their input.

const AppError = require('../utils/AppError');

// Validates and normalises request input. Parsed values end up on req.valid
// (Express 5 makes req.query read-only, so we don't overwrite it).
const validate = (schemas) => (req, _res, next) => {
  req.valid = { body: req.body, query: req.query, params: req.params };

  for (const part of ['params', 'query', 'body']) {
    if (!schemas[part]) continue;
    const result = schemas[part].safeParse(req[part] ?? {});
    if (!result.success) {
      const details = result.error.issues.map((issue) => ({
        field: [part, ...issue.path].join('.'),
        message: issue.message,
      }));
      throw AppError.badRequest('Some fields are invalid', 'VALIDATION_ERROR', details);
    }
    req.valid[part] = result.data;
  }
  next();
};

module.exports = validate;
