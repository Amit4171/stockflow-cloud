// Base RTK Query API: the browser sends the HttpOnly session cookie by itself
// (same origin); we add the anti-CSRF header the server wants on writes, and
// the in-memory token where a browser blocks the cookie (sessionToken.js).
// Logs the user out on 401 and turns API errors into readable messages.

import { createApi, fetchBaseQuery } from '@reduxjs/toolkit/query/react';
import { logout } from '../features/auth/authSlice';
import { upgradePromptShown } from '../features/ui/uiSlice';
import { applyAuthHeaders, setSessionToken } from './sessionToken';

const rawBaseQuery = fetchBaseQuery({
  baseUrl: '/api',
  credentials: 'same-origin',
  prepareHeaders: (headers) => applyAuthHeaders(headers),
});

// A 401 anywhere means the session is gone - drop it and let the router send
// the user back to the login page.
async function baseQuery(args, api, extra) {
  const result = await rawBaseQuery(args, api, extra);
  if (result.error?.status === 401 && api.endpoint !== 'login') {
    setSessionToken('');
    api.dispatch(logout());
    api.dispatch(apiSlice.util.resetApiState());
  }
  // 402 = the plan doesn't cover this (module not included, limit reached, or
  // subscription lapsed). Show the upgrade prompt and refresh the plan info,
  // since the server may know something newer than our cached copy.
  if (result.error?.status === 402) {
    api.dispatch(upgradePromptShown(result.error.data?.error || { message: 'Your plan does not include this.' }));
    api.dispatch(apiSlice.util.invalidateTags(['Me']));
  }
  return result;
}

const apiSlice = createApi({
  reducerPath: 'api',
  baseQuery,
  tagTypes: [
    'Me', 'Unit', 'User', 'Product', 'Inventory', 'Movement', 'Supplier', 'Customer', 'Purchase', 'Receipt',
    'Bom', 'Production', 'Transfer', 'Sales', 'Invoice', 'Dashboard', 'Report', 'Audit', 'Billing', 'Platform',
    'Warehouse', 'Sku', 'ChannelOrder', 'Reconciliation', 'Job', 'StockPolicy', 'StockImport', 'ChannelStock',
    'Integration', 'TallyPosting', 'TallyMapping', 'TallyStock', 'IntegrationLog', 'IntegrationItems', 'IntegrationJobs', 'IntegrationWebhook', 'IntegrationSimulator',
    'WhatsAppMessage', 'WhatsAppTemplate', 'Brand', 'JobWork',
  ],
  endpoints: () => ({}),
});

export const api = apiSlice;

// Drop empty filter values so they don't end up as ?unit=&type=
export function clean(params = {}) {
  return Object.fromEntries(Object.entries(params).filter(([, v]) => v !== '' && v !== undefined && v !== null && v !== false));
}

// Anything that moves stock can change most screens.
// Anything that moves stock also changes what each warehouse and SKU holds.
export const STOCK_TAGS = ['Inventory', 'Movement', 'Dashboard', 'Report', 'Audit', 'Product', 'Warehouse', 'Sku', 'ChannelOrder', 'Reconciliation', 'ChannelStock'];

export function errorMessage(error, fallback = 'Something went wrong') {
  return error?.data?.error?.message || error?.error || fallback;
}
