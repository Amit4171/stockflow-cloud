// API calls for sales orders and invoices.

import { api, clean, STOCK_TAGS } from '../../services/api';

export const salesApi = api.injectEndpoints({
  endpoints: (build) => ({
    salesOrders: build.query({ query: (params) => ({ url: '/sales', params: clean(params) }), providesTags: ['Sales'] }),
    createSalesOrder: build.mutation({ query: (body) => ({ url: '/sales', method: 'POST', body }), invalidatesTags: ['Sales', 'Dashboard', 'Audit'] }),
    salesAction: build.mutation({
      query: ({ id, action, body }) => ({ url: `/sales/${id}/${action}`, method: 'POST', body: body || {} }),
      invalidatesTags: ['Sales', 'Invoice', ...STOCK_TAGS],
    }),
    invoices: build.query({ query: (params) => ({ url: '/invoices', params: clean(params) }), providesTags: ['Invoice'] }),
    invoice: build.query({ query: (id) => `/invoices/${id}`, providesTags: ['Invoice'] }),
    payInvoice: build.mutation({ query: (id) => ({ url: `/invoices/${id}/pay`, method: 'POST' }), invalidatesTags: ['Invoice', 'Dashboard', 'Report', 'Audit'] }),
  }),
});

export const {
  useSalesOrdersQuery, useCreateSalesOrderMutation, useSalesActionMutation,
  useInvoicesQuery, useInvoiceQuery, usePayInvoiceMutation,
} = salesApi;
