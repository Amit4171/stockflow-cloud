// API calls for warehouses (inside a business unit) and company SKUs.

import { api, clean } from '../../services/api';

export const warehousesApi = api.injectEndpoints({
  endpoints: (build) => ({
    warehouses: build.query({ query: (params) => ({ url: '/warehouses', params: clean(params) }), providesTags: ['Warehouse'] }),
    createWarehouse: build.mutation({ query: (body) => ({ url: '/warehouses', method: 'POST', body }), invalidatesTags: ['Warehouse', 'Audit'] }),
    updateWarehouse: build.mutation({
      query: ({ id, ...body }) => ({ url: `/warehouses/${id}`, method: 'PATCH', body }),
      invalidatesTags: ['Warehouse', 'Inventory', 'Audit'],
    }),

    skus: build.query({ query: (params) => ({ url: '/skus', params: clean(params) }), providesTags: ['Sku'] }),
    createSku: build.mutation({ query: (body) => ({ url: '/skus', method: 'POST', body }), invalidatesTags: ['Sku', 'Brand', 'Audit'] }),
    updateSku: build.mutation({ query: ({ id, ...body }) => ({ url: `/skus/${id}`, method: 'PATCH', body }), invalidatesTags: ['Sku', 'Brand', 'Audit'] }),
  }),
});

export const {
  useWarehousesQuery, useCreateWarehouseMutation, useUpdateWarehouseMutation,
  useSkusQuery, useCreateSkuMutation, useUpdateSkuMutation,
} = warehousesApi;
