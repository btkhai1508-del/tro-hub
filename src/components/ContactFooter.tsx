import { formatPhoneSpaced, useSupportContact } from '../lib/paymentPortal';
import { useDockClearance } from '../lib/useDockClearance';
import { PhotoCredit } from './PhotoCredit';

/**
 * Last line of every page on phones (where the bottom bar shows; the sidebar has the contact on wide screens).
 * Sits at the end of the scrolled content; the page's `.dock-clear` padding keeps it above the bar.
 */
export function ContactFooter({ houseId }: { houseId?: string }) {
  const contact = useSupportContact(houseId);
  useDockClearance();
  if (!contact) return <div className="lg:hidden pt-6"><PhotoCredit placement="footer" /></div>;
  return (
    <footer className="lg:hidden px-4 pt-6 text-center apple-subheadline kit-text-secondary">
      {contact.label}:{' '}
      {contact.kind === 'email' ? (
        <a href={`mailto:${contact.email}`} className="font-semibold underline-offset-2 break-all select-all">{contact.email}</a>
      ) : (
        <>
          <a href={`tel:${contact.phone}`} className="font-semibold underline-offset-2 whitespace-nowrap font-num">{formatPhoneSpaced(contact.phone)}</a> · <a href={`https://zalo.me/${contact.phone}`} target="_blank" rel="noopener noreferrer" className="font-semibold underline-offset-2">Zalo</a>
        </>
      )}
      <PhotoCredit placement="footer" />
    </footer>
  );
}
