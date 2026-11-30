// Logged-in session (user, company, subscription), kept in localStorage so a
// page refresh doesn't log the user out. The login token itself is NOT kept
// here (Stage 11): the server puts it in an HttpOnly cookie that page scripts
// can't read. `signedIn` only says "we believe there is a session"; the first
// API answer of 401 corrects it.

import { createSlice } from '@reduxjs/toolkit';

const STORAGE_KEY = 'stockflow.session';

// localStorage can be unavailable (embedded previews, strict privacy settings)
// and then throws on access. Losing "remember me" is fine; losing the login is not,
// so storage errors never reach the reducers.
function loadSession() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
  } catch {
    return {};
  }
}

function saveSession(session) {
  try {
    if (session) localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // storage blocked - session lives in memory for this tab only
  }
}

const saved = loadSession();
// Sessions saved before Stage 11 held the token itself. Drop them: the user
// signs in once more and gets the cookie.
if (saved.token) saveSession(null);
const restored = saved.token ? {} : saved;

const authSlice = createSlice({
  name: 'auth',
  initialState: {
    signedIn: Boolean(restored.signedIn),
    user: restored.user || null,
    units: restored.units || [],
    company: restored.company || null,
    subscription: restored.subscription || null,
  },
  reducers: {
    sessionStarted(state, { payload }) {
      state.signedIn = true;
      state.user = payload.user;
      saveSession({ signedIn: true, user: state.user, units: state.units });
    },
    profileLoaded(state, { payload }) {
      state.user = payload.user;
      state.units = payload.units;
      state.company = payload.company || null;
      state.subscription = payload.subscription || null;
      saveSession({ signedIn: state.signedIn, user: state.user, units: state.units, company: state.company, subscription: state.subscription });
    },
    // After a password change the old token is dead; the API has already set
    // the new cookie.
    passwordChanged(state) {
      if (state.user) state.user.mustChangePassword = false;
      saveSession({ signedIn: state.signedIn, user: state.user, units: state.units, company: state.company, subscription: state.subscription });
    },
    logout(state) {
      state.signedIn = false;
      state.user = null;
      state.units = [];
      state.company = null;
      state.subscription = null;
      saveSession(null);
    },
  },
});

export const { sessionStarted, profileLoaded, passwordChanged, logout } = authSlice.actions;
export default authSlice.reducer;

export const selectUser = (state) => state.auth.user;
export const selectSignedIn = (state) => state.auth.signedIn;
export const selectUnits = (state) => state.auth.units;
export const selectSubscription = (state) => state.auth.subscription;
export const selectCompany = (state) => state.auth.company;
