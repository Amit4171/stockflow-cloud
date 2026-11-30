// Dropdown of the business units the user may work in.

import { Select } from '../ui';
import { useSession } from '../../hooks/useSession';
import { canUseUnit } from '../../utils/permissions';

// Picks one of the units the signed-in user can work in.
export default function UnitSelect({ value, onChange, placeholder = 'Select unit', exclude, allowAll, filter, ...props }) {
  const { units, user } = useSession();
  const options = units.filter((u) => u._id !== exclude && canUseUnit(user, u._id) && (!filter || filter(u)));
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} placeholder={allowAll ? 'All units' : placeholder} {...props}>
      {options.map((u) => (
        <option key={u._id} value={u._id}>
          {u.code} · {u.name}
        </option>
      ))}
    </Select>
  );
}
