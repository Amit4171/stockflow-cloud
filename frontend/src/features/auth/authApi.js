// API calls for login, sign-up, the current user and passwords.

import { api } from '../../services/api';
import { setSessionToken } from '../../services/sessionToken';

// Login, sign-up and password change answer with { data: { token } }. Keep it
// in memory as the cookie fallback (services/sessionToken.js).
async function keepToken(_arg, { queryFulfilled }) {
  try {
    const { data } = await queryFulfilled;
    if (data?.data?.token) setSessionToken(data.data.token);
  } catch {
    // failed request - the screen shows the error
  }
}

export const authApi = api.injectEndpoints({
  endpoints: (build) => ({
    login: build.mutation({ query: (body) => ({ url: '/auth/login', method: 'POST', body }), onQueryStarted: keepToken }),
    // Clears the HttpOnly cookie, which page scripts can't do themselves.
    logout: build.mutation({
      query: () => ({ url: '/auth/logout', method: 'POST' }),
      onQueryStarted: async (_arg, { queryFulfilled }) => {
        try { await queryFulfilled; } catch { /* signed out locally either way */ }
        setSessionToken('');
      },
    }),
    register: build.mutation({ query: (body) => ({ url: '/auth/register', method: 'POST', body }), onQueryStarted: keepToken }),
    me: build.query({ query: () => '/auth/me', providesTags: ['Me'] }),
    changePassword: build.mutation({ query: (body) => ({ url: '/auth/change-password', method: 'POST', body }), onQueryStarted: keepToken }),
    forgotPassword: build.mutation({ query: (body) => ({ url: '/auth/forgot-password', method: 'POST', body }) }),
    resetPassword: build.mutation({ query: (body) => ({ url: '/auth/reset-password', method: 'POST', body }) }),
  }),
});

export const {
  useLoginMutation, useLogoutMutation, useRegisterMutation, useMeQuery,
  useChangePasswordMutation, useForgotPasswordMutation, useResetPasswordMutation,
} = authApi;
