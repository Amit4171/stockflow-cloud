// API calls for units, users, items, suppliers and customers.

import { api, clean } from '../../services/api';

// Master data: units, users, items, suppliers, customers.
export const catalogApi = api.injectEndpoints({
  endpoints: (build) => ({
    units: build.query({ query: (params) => ({ url: '/units', params: clean(params) }), providesTags: ['Unit'] }),
    createUnit: build.mutation({ query: (body) => ({ url: '/units', method: 'POST', body }), invalidatesTags: ['Unit', 'Me', 'Brand'] }),
    updateUnit: build.mutation({ query: ({ id, ...body }) => ({ url: `/units/${id}`, method: 'PATCH', body }), invalidatesTags: ['Unit', 'Me', 'Brand'] }),

    users: build.query({ query: (params) => ({ url: '/users', params: clean(params) }), providesTags: ['User'] }),
    createUser: build.mutation({ query: (body) => ({ url: '/users', method: 'POST', body }), invalidatesTags: ['User', 'Brand'] }),
    updateUser: build.mutation({ query: ({ id, ...body }) => ({ url: `/users/${id}`, method: 'PATCH', body }), invalidatesTags: ['User', 'Me', 'Brand'] }),

    products: build.query({ query: (params) => ({ url: '/products', params: clean(params) }), providesTags: ['Product'] }),
    product: build.query({ query: (id) => `/products/${id}`, providesTags: ['Product', 'Inventory'] }),
    equivalents: build.query({ query: (id) => `/products/${id}/equivalents`, providesTags: ['Product'] }),
    createProduct: build.mutation({ query: (body) => ({ url: '/products', method: 'POST', body }), invalidatesTags: ['Product', 'Inventory', 'Dashboard'] }),
    updateProduct: build.mutation({ query: ({ id, ...body }) => ({ url: `/products/${id}`, method: 'PATCH', body }), invalidatesTags: ['Product', 'Inventory', 'Dashboard'] }),

    suppliers: build.query({ query: (params) => ({ url: '/suppliers', params: clean(params) }), providesTags: ['Supplier'] }),
    createSupplier: build.mutation({ query: (body) => ({ url: '/suppliers', method: 'POST', body }), invalidatesTags: ['Supplier'] }),
    updateSupplier: build.mutation({ query: ({ id, ...body }) => ({ url: `/suppliers/${id}`, method: 'PATCH', body }), invalidatesTags: ['Supplier'] }),

    customers: build.query({ query: (params) => ({ url: '/customers', params: clean(params) }), providesTags: ['Customer'] }),
    createCustomer: build.mutation({ query: (body) => ({ url: '/customers', method: 'POST', body }), invalidatesTags: ['Customer'] }),
    updateCustomer: build.mutation({ query: ({ id, ...body }) => ({ url: `/customers/${id}`, method: 'PATCH', body }), invalidatesTags: ['Customer'] }),
  }),
});

export const {
  useUnitsQuery, useCreateUnitMutation, useUpdateUnitMutation,
  useUsersQuery, useCreateUserMutation, useUpdateUserMutation,
  useProductsQuery, useProductQuery, useEquivalentsQuery, useCreateProductMutation, useUpdateProductMutation,
  useSuppliersQuery, useCreateSupplierMutation, useUpdateSupplierMutation,
  useCustomersQuery, useCreateCustomerMutation, useUpdateCustomerMutation,
} = catalogApi;
