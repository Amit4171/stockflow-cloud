// API calls for brands (Stage 9): the list, the owner's overview, set-up.

import { api, clean } from '../../services/api';

export const brandsApi = api.injectEndpoints({
  endpoints: (build) => ({
    brands: build.query({ query: (params) => ({ url: '/brands', params: clean(params) }), providesTags: ['Brand'] }),
    brandOverview: build.query({ query: () => '/brands/overview', providesTags: ['Brand', 'Dashboard'] }),
    brand: build.query({ query: (id) => `/brands/${id}`, providesTags: ['Brand'] }),
    createBrand: build.mutation({ query: (body) => ({ url: '/brands', method: 'POST', body }), invalidatesTags: ['Brand', 'Audit'] }),
    // Switching a brand off changes who can see which units.
    updateBrand: build.mutation({ query: ({ id, ...body }) => ({ url: `/brands/${id}`, method: 'PATCH', body }), invalidatesTags: ['Brand', 'Me', 'Audit'] }),
  }),
});

export const {
  useBrandsQuery, useBrandOverviewQuery, useBrandQuery, useCreateBrandMutation, useUpdateBrandMutation,
} = brandsApi;
