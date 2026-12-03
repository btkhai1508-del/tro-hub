import { formatPhoneSpaced, useContactPhone } from '../lib/paymentPortal';
import { useDockClearance } from '../lib/useDockClearance';

/**
 * Last line of every page on phones (where the bottom bar shows; the sidebar has the contact on wide screens).
 * Sits at the end of the scrolled content; the page's `.dock-clear` padding keeps it above the bar.
 */
export function ContactFooter({ houseId }: { houseId?: string }) {
  const phone = useContactPhone(houseId);
  useDockClearance();
  return (
    <footer className="lg:hidden px-4 pt-6 text-center apple-subheadline kit-text-secondary">
      Liên hệ ban quản lý: <a href={`tel:${phone}`} className="font-semibold underline-offset-2 whitespace-nowrap font-num">{formatPhoneSpaced(phone)}</a> · <a href={`https://zalo.me/${phone}`} target="_blank" rel="noopener noreferrer" className="font-semibold underline-offset-2">Zalo</a>
    </footer>
  );
}
