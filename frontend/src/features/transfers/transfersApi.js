// API calls for stock transfers.

import { api, clean, STOCK_TAGS } from '../../services/api';

export const transfersApi = api.injectEndpoints({
  endpoints: (build) => ({
    transfers: build.query({ query: (params) => ({ url: '/transfers', params: clean(params) }), providesTags: ['Transfer'] }),
    createTransfer: build.mutation({ query: (body) => ({ url: '/transfers', method: 'POST', body }), invalidatesTags: ['Transfer', ...STOCK_TAGS] }),
    transferAction: build.mutation({
      query: ({ id, action, note, warehouse }) => ({ url: `/transfers/${id}/${action}`, method: 'POST', body: { ...(note && { note }), ...(warehouse && { warehouse }) } }),
      invalidatesTags: ['Transfer', ...STOCK_TAGS],
    }),
  }),
});

export const { useTransfersQuery, useCreateTransferMutation, useTransferActionMutation } = transfersApi;
