// API calls for job work orders (Stage 9).

import { api, clean, STOCK_TAGS } from '../../services/api';

export const jobWorkApi = api.injectEndpoints({
  endpoints: (build) => ({
    jobWorkOrders: build.query({ query: (params) => ({ url: '/job-work', params: clean(params) }), providesTags: ['JobWork'] }),
    jobWorkOrder: build.query({ query: (id) => `/job-work/${id}`, providesTags: ['JobWork'] }),
    jobWorkers: build.query({ query: (params) => ({ url: '/job-work/workers', params: clean(params) }), providesTags: ['JobWork', 'Supplier'] }),
    challan: build.query({ query: ({ id, number }) => `/job-work/${id}/challans/${number}`, providesTags: ['JobWork'] }),
    createJobWork: build.mutation({ query: (body) => ({ url: '/job-work', method: 'POST', body }), invalidatesTags: ['JobWork', 'Warehouse', 'Audit'] }),
    // issue | receive | return | close | cancel - all can move stock.
    jobWorkAction: build.mutation({
      query: ({ id, action, body }) => ({ url: `/job-work/${id}/${action}`, method: 'POST', body: body || {} }),
      invalidatesTags: ['JobWork', ...STOCK_TAGS],
    }),
  }),
});

export const {
  useJobWorkOrdersQuery, useJobWorkOrderQuery, useJobWorkersQuery, useChallanQuery, useCreateJobWorkMutation, useJobWorkActionMutation,
} = jobWorkApi;
