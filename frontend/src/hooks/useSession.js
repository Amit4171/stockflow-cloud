// Current user, company and plan helpers (can this user do X, does the plan
// include module Y) for components.

import { useSelector } from 'react-redux';
import { selectCompany, selectSubscription, selectUnits, selectUser } from '../features/auth/authSlice';
import { can } from '../utils/permissions';

export function useSession() {
  const user = useSelector(selectUser);
  const units = useSelector(selectUnits);
  const company = useSelector(selectCompany);
  const subscription = useSelector(selectSubscription);
  const activeUnit = useSelector((s) => s.ui.activeUnit);
  // Fall back to "all" if the stored unit is no longer accessible.
  const unit = units.some((u) => u._id === activeUnit) ? activeUnit : '';
  return {
    user,
    units,
    company,
    subscription,
    activeUnit: unit,
    can: (permission) => can(user, permission),
    // Is this module part of the company's plan? Until /auth/me has answered
    // once, assume yes - the server has the final word either way.
    // A list means "any of these" (suppliers serve purchasing and job work).
    has: (module) => !subscription || [].concat(module).some((m) => subscription.modules.includes(m)),
    readOnly: Boolean(subscription?.readOnly),
  };
}
