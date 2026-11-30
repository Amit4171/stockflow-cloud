// API calls for stock files (CSV / Excel imports) and channel stock shares.

import { api, clean, STOCK_TAGS } from '../../services/api';

export const importsApi = api.injectEndpoints({
  endpoints: (build) => ({
    imports: build.query({ query: (params) => ({ url: '/imports', params: clean(params) }), providesTags: ['StockImport'] }),
    stockImport: build.query({ query: (id) => `/imports/${id}`, providesTags: (_r, _e, id) => [{ type: 'StockImport', id }] }),
    importRows: build.query({ query: ({ id, ...params }) => ({ url: `/imports/${id}/rows`, params: clean(params) }), providesTags: (_r, _e, { id }) => [{ type: 'StockImport', id }] }),
    // The file goes as the raw body; the server reads the bytes itself.
    uploadImport: build.mutation({
      query: ({ unit, file }) => ({
        url: '/imports',
        method: 'POST',
        params: { unit },
        body: file,
        headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) },
      }),
      invalidatesTags: ['StockImport'],
    }),
    previewImport: build.mutation({
      query: ({ id, ...body }) => ({ url: `/imports/${id}/preview`, method: 'POST', body }),
      invalidatesTags: (_r, _e, { id }) => ['StockImport', { type: 'StockImport', id }],
    }),
    confirmImport: build.mutation({
      query: ({ id, ...body }) => ({ url: `/imports/${id}/confirm`, method: 'POST', body }),
      invalidatesTags: (_r, _e, { id }) => ['StockImport', { type: 'StockImport', id }, ...STOCK_TAGS],
    }),
    reviewImport: build.mutation({
      query: ({ id, decisions }) => ({ url: `/imports/${id}/review`, method: 'POST', body: { decisions } }),
      invalidatesTags: (_r, _e, { id }) => ['StockImport', { type: 'StockImport', id }, ...STOCK_TAGS],
    }),
    cancelImport: build.mutation({
      query: (id) => ({ url: `/imports/${id}/cancel`, method: 'POST' }),
      invalidatesTags: (_r, _e, id) => ['StockImport', { type: 'StockImport', id }],
    }),

    channelStock: build.query({ query: (params) => ({ url: '/channel-stock', params: clean(params) }), providesTags: ['ChannelStock'] }),
    setAllocation: build.mutation({ query: (body) => ({ url: '/channel-stock/allocation', method: 'PUT', body }), invalidatesTags: ['ChannelStock', 'Audit'] }),
  }),
});

export const {
  useImportsQuery, useStockImportQuery, useImportRowsQuery, useUploadImportMutation, usePreviewImportMutation,
  useConfirmImportMutation, useReviewImportMutation, useCancelImportMutation,
  useChannelStockQuery, useSetAllocationMutation,
} = importsApi;
