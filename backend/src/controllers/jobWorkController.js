// HTTP layer for job work orders (Stage 9).

const jobWork = require('../services/jobWorkService');

const id = (req) => req.valid.params.id;

module.exports = {
  list: async (req, res) => res.json(await jobWork.listOrders(req.valid.query, req.user)),
  workers: async (req, res) => res.json({ data: await jobWork.jobWorkerSummary(req.valid.query, req.user) }),
  get: async (req, res) => res.json({ data: await jobWork.getOrder(id(req), req.user) }),
  challan: async (req, res) => res.json({ data: await jobWork.getChallan(id(req), req.valid.params.number, req.user) }),
  create: async (req, res) => res.status(201).json({ data: await jobWork.createOrder(req.valid.body, req.user) }),
  issue: async (req, res) => {
    const { order, challan } = await jobWork.issueMaterials(id(req), req.valid.body, req.user);
    res.status(201).json({ data: order, challan });
  },
  receive: async (req, res) => {
    const { order, receipt } = await jobWork.receiveGoods(id(req), req.valid.body, req.user);
    res.status(201).json({ data: order, receipt });
  },
  returnMaterial: async (req, res) => {
    const { order, return: number } = await jobWork.returnMaterial(id(req), req.valid.body, req.user);
    res.status(201).json({ data: order, return: number });
  },
  close: async (req, res) => res.json({ data: await jobWork.closeOrder(id(req), req.valid.body, req.user) }),
  cancel: async (req, res) => res.json({ data: await jobWork.cancelOrder(id(req), req.valid.body, req.user) }),
};
