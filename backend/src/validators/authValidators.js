// Input rules for sign-up and login.

const { z } = require('./common');

const password = z.string().min(8, 'Password must be at least 8 characters').max(128);

// Two-letter GST state codes (KA = Karnataka, MH = Maharashtra ...).
const STATE_CODES = ['AN', 'AP', 'AR', 'AS', 'BR', 'CH', 'CG', 'DD', 'DL', 'GA', 'GJ', 'HR', 'HP', 'JK', 'JH', 'KA', 'KL', 'LA', 'LD', 'MP', 'MH', 'MN', 'ML', 'MZ', 'NL', 'OD', 'PY', 'PB', 'RJ', 'SK', 'TN', 'TS', 'TR', 'UP', 'UK', 'WB'];

const register = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.email('Enter a valid email').max(200),
  password,
  companyName: z.string().trim().min(2, 'Company name is too short').max(160).optional(),
  state: z.enum(STATE_CODES, 'Pick your state').optional(),
  gstin: z.string().trim().toUpperCase().regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'GSTIN looks wrong').optional().or(z.literal('').transform(() => undefined)),
});

const login = z.object({
  email: z.email('Enter a valid email'),
  password: z.string().min(1, 'Password is required'),
});

const forgotPassword = z.object({ email: z.email('Enter a valid email') });

const resetPassword = z.object({
  token: z.string().min(20).max(200),
  password,
});

const changePassword = z.object({
  currentPassword: z.string().min(1, 'Enter your current password'),
  newPassword: password,
}).refine((d) => d.currentPassword !== d.newPassword, { message: 'Choose a password different from the current one', path: ['newPassword'] });

module.exports = { register, login, password, forgotPassword, resetPassword, changePassword, STATE_CODES };
