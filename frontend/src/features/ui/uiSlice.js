// UI state: the selected unit (remembered between visits) and toast messages.

import { createSlice, nanoid } from '@reduxjs/toolkit';

// Storage can be blocked (embedded previews, privacy modes) and throws when it is.
// Remembering the unit is a nicety, so failures are ignored.
const remembered = {
  get: (key) => { try { return localStorage.getItem(key); } catch { return null; } },
  set: (key, value) => { try { localStorage.setItem(key, value); } catch { /* ignore */ } },
};

const uiSlice = createSlice({
  name: 'ui',
  initialState: {
    // '' means "all units I can see"
    activeUnit: remembered.get('stockflow.unit') || '',
    toasts: [],
    // Set when the server answers 402 - the plan doesn't cover what was tried.
    upgradePrompt: null,
  },
  reducers: {
    unitSelected(state, { payload }) {
      state.activeUnit = payload;
      remembered.set('stockflow.unit', payload);
    },
    toastAdded: {
      reducer(state, { payload }) {
        state.toasts.push(payload);
      },
      prepare: (kind, message) => ({ payload: { id: nanoid(), kind, message } }),
    },
    toastDismissed(state, { payload }) {
      state.toasts = state.toasts.filter((t) => t.id !== payload);
    },
    upgradePromptShown(state, { payload }) {
      state.upgradePrompt = payload;
    },
    upgradePromptClosed(state) {
      state.upgradePrompt = null;
    },
  },
});

export const { unitSelected, toastAdded, toastDismissed, upgradePromptShown, upgradePromptClosed } = uiSlice.actions;
export default uiSlice.reducer;
