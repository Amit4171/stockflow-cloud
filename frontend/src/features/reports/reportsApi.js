// API calls for the dashboard, reports and audit log.

import { api, clean } from '../../services/api';

export const reportsApi = api.injectEndpoints({
  endpoints: (build) => ({
    dashboard: build.query({ query: (params) => ({ url: '/dashboard', params: clean(params) }), providesTags: ['Dashboard'] }),
    report: build.query({ query: ({ name, ...params }) => ({ url: `/reports/${name}`, params: clean(params) }), providesTags: ['Report'] }),
    auditLogs: build.query({ query: (params) => ({ url: '/audit-logs', params: clean(params) }), providesTags: ['Audit'] }),
  }),
});

export const { useDashboardQuery, useReportQuery, useAuditLogsQuery } = reportsApi;
