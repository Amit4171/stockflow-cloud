// Brand picker. As a form field, '' means "no brand". As a filter
// (`filter`), '' means every brand; `allowNone` adds 'none' for things
// outside any brand (where the API supports it). Both render nothing while the company has no brands, so
// companies that never use brands never see them.

import { useBrandsQuery } from '../../features/brands/brandsApi';
import { Field, Select } from '../ui';

export default function BrandSelect({ value, onChange, filter = false, allowNone = false, className, ...props }) {
  const { data } = useBrandsQuery();
  const brands = data?.data || [];
  if (!brands.length) return null;
  return (
    <Select value={value || ''} onChange={(e) => onChange(e.target.value)} className={className} aria-label={filter ? 'Brand filter' : 'Brand'} {...props}>
      <option value="">{filter ? 'All brands' : 'No brand'}</option>
      {filter && allowNone && <option value="none">No brand</option>}
      {brands.map((b) => <option key={b._id} value={b._id}>{b.code} · {b.name}</option>)}
    </Select>
  );
}

// The same picker inside a labelled form field.
export function BrandField({ value, onChange, label = 'Brand', hint, className }) {
  const { data } = useBrandsQuery();
  if (!data?.data.length) return null;
  return <Field label={label} hint={hint} className={className}><BrandSelect value={value} onChange={onChange} /></Field>;
}
