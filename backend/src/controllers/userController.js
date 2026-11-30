// HTTP layer for the company's own user accounts (admin only).

const users = require('../services/userService');

module.exports = {
  list: async (req, res) => res.json(await users.listUsers(req.valid.query)),
  create: async (req, res) => res.status(201).json({ data: await users.createUser(req.valid.body, req.user) }),
  update: async (req, res) => res.json({ data: await users.updateUser(req.valid.params.id, req.valid.body, req.user) }),
};
