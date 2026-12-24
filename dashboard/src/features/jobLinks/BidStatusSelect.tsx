import { BID_STATUSES, type BidStatus } from '../../api/types';
import { BID_LABEL } from './constants';

export function BidStatusSelect({ value, onChange, disabled, compact, label = 'Bid status' }:
  { value: BidStatus; onChange: (s: BidStatus) => void; disabled?: boolean; compact?: boolean; label?: string }) {
  return (
    <select
      className={`bid-select bid-${value}${compact ? ' compact' : ''}`}
      value={value}
      disabled={disabled}
      aria-label={label}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => onChange(e.target.value as BidStatus)}
    >
      {BID_STATUSES.map((s) => (
        <option key={s} value={s}>{BID_LABEL[s]}</option>
      ))}
    </select>
  );
}
