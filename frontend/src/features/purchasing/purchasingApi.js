// API calls for purchase orders and goods receipts.

import { api, clean, STOCK_TAGS } from '../../services/api';

export const purchasingApi = api.injectEndpoints({
  endpoints: (build) => ({
    purchases: build.query({ query: (params) => ({ url: '/purchases', params: clean(params) }), providesTags: ['Purchase'] }),
    createPurchase: build.mutation({ query: (body) => ({ url: '/purchases', method: 'POST', body }), invalidatesTags: ['Purchase', 'Dashboard', 'Report', 'Audit'] }),
    purchaseAction: build.mutation({ query: ({ id, action }) => ({ url: `/purchases/${id}/${action}`, method: 'POST' }), invalidatesTags: ['Purchase', 'Dashboard', 'Audit'] }),
    receipts: build.query({ query: (params) => ({ url: '/receipts', params: clean(params) }), providesTags: ['Receipt'] }),
    createReceipt: build.mutation({ query: (body) => ({ url: '/receipts', method: 'POST', body }), invalidatesTags: ['Receipt', 'Purchase', ...STOCK_TAGS] }),
  }),
});

export const { usePurchasesQuery, useCreatePurchaseMutation, usePurchaseActionMutation, useReceiptsQuery, useCreateReceiptMutation } = purchasingApi;
