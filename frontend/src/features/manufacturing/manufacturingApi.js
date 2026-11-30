// API calls for BOMs and production orders.

import { api, clean, STOCK_TAGS } from '../../services/api';

export const manufacturingApi = api.injectEndpoints({
  endpoints: (build) => ({
    boms: build.query({ query: (params) => ({ url: '/bom', params: clean(params) }), providesTags: ['Bom'] }),
    createBom: build.mutation({ query: (body) => ({ url: '/bom', method: 'POST', body }), invalidatesTags: ['Bom', 'Audit'] }),
    deactivateBom: build.mutation({ query: (id) => ({ url: `/bom/${id}/deactivate`, method: 'POST' }), invalidatesTags: ['Bom', 'Audit'] }),

    productionOrders: build.query({ query: (params) => ({ url: '/production', params: clean(params) }), providesTags: ['Production'] }),
    createProductionOrder: build.mutation({ query: (body) => ({ url: '/production', method: 'POST', body }), invalidatesTags: ['Production', 'Dashboard', 'Audit'] }),
    productionAction: build.mutation({
      query: ({ id, action, body }) => ({ url: `/production/${id}/${action}`, method: 'POST', body: body || {} }),
      invalidatesTags: ['Production', ...STOCK_TAGS],
    }),
  }),
});

export const {
  useBomsQuery, useCreateBomMutation, useDeactivateBomMutation,
  useProductionOrdersQuery, useCreateProductionOrderMutation, useProductionActionMutation,
} = manufacturingApi;
