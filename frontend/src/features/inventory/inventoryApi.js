// API calls for stock, low-stock, movements, adjustments and warehouse moves.

import { api, clean, STOCK_TAGS } from '../../services/api';

export const inventoryApi = api.injectEndpoints({
  endpoints: (build) => ({
    inventory: build.query({ query: (params) => ({ url: '/inventory', params: clean(params) }), providesTags: ['Inventory'] }),
    lowStock: build.query({ query: (params) => ({ url: '/inventory/low-stock', params: clean(params) }), providesTags: ['Inventory'] }),
    movements: build.query({ query: (params) => ({ url: '/inventory/movements', params: clean(params) }), providesTags: ['Movement'] }),
    adjustStock: build.mutation({ query: (body) => ({ url: '/inventory/adjust', method: 'POST', body }), invalidatesTags: STOCK_TAGS }),
    moveStock: build.mutation({ query: (body) => ({ url: '/inventory/move', method: 'POST', body }), invalidatesTags: STOCK_TAGS }),
    holdStock: build.mutation({ query: (body) => ({ url: '/inventory/hold', method: 'POST', body }), invalidatesTags: STOCK_TAGS }),
    releaseStock: build.mutation({ query: (body) => ({ url: '/inventory/release', method: 'POST', body }), invalidatesTags: STOCK_TAGS }),
    setSafety: build.mutation({ query: (body) => ({ url: '/inventory/safety', method: 'POST', body }), invalidatesTags: STOCK_TAGS }),
    availability: build.query({ query: (params) => ({ url: '/inventory/availability', params: clean(params) }), providesTags: ['Inventory'] }),
  }),
});

export const {
  useInventoryQuery, useLowStockQuery, useMovementsQuery, useAdjustStockMutation, useMoveStockMutation,
  useHoldStockMutation, useReleaseStockMutation, useSetSafetyMutation, useAvailabilityQuery,
} = inventoryApi;
