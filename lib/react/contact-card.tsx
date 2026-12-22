import { fillText, formatDay, formatMoney } from "@handijitcom/app-kit";
import {
  type AddressId,
  type Balance,
  type ContactAddress,
  type ContactDetail,
  type ContactNote,
  dueRuleLabel,
  type LinkId,
  linkKindLabel,
  type Movement,
  parentKindLabel,
  type Period,
  type PersonId,
  type RiskCheck,
  type Statement,
  type Tag,
  type TagTone,
} from "@handijitcom/domain-party";
import { Badge, Button, Tabs, UIVariant } from "@handijitcom/ui";
import type { ReactElement, ReactNode } from "react";

import { Amount } from "./amount";
import { LedgerTable } from "./ledger-table";
import { usePartyTexts } from "./texts-context";

/**
 * A tag's stored colour family on ui's badge. The stored `ink` (ui 3's amber-less emphasis) draws
 * as ui 4's `warning`, so tags saved before ui 4 keep their meaning without a data migration.
 */
const badgeToneOf = (
  tone: TagTone
): "neutral" | "warning" | "danger" | "info" =>
  tone === "ink" ? "warning" : tone;

/** The tabs of the card. */
type ContactCardTab =
  "summary" | "movements" | "persons" | "addresses" | "links" | "notes";

/** Props of `ContactCard`. */
type ContactCardProps = {
  /** `contacts.detail`'s answer. */
  contact: ContactDetail;
  /** `ledger.contactBalances`: one per account. */
  balances: readonly Balance[];
  /** `ledger.checkRisk` of the account shown, for the limit line; left out: not shown. */
  risk?: RiskCheck | null;
  /** The movements tab's statement; left out: the tab says there are none. */
  statement?: Statement | null;
  notes?: readonly ContactNote[];
  /** Every tag, for the names and tones of the contact's tags. */
  tags?: readonly Tag[];
  groupName?: string;
  /** Buttons beside the title (Düzenle, Ekstre yazdır). */
  actions?: ReactNode;
  /** The open tab; left out, the card keeps its own (starting on the summary). */
  tab?: ContactCardTab;
  onTabChange?: (tab: ContactCardTab) => void;
  onOpenMovement?: (movement: Movement) => void;
  /** Shows an add button on the people tab. */
  onAddPerson?: () => void;
  onEditPerson?: (personId: PersonId) => void;
  onAddAddress?: () => void;
  onEditAddress?: (addressId: AddressId) => void;
  /** Shows an add button on the bonds tab. */
  onAddLink?: () => void;
  onEditLink?: (linkId: LinkId) => void;
  onAddNote?: () => void;
  testId?: string;
};

// A location's indent in its tree; deeper ones stay at the last step.
const DEPTH_CLASSES = [
  "",
  "hd-party-card__item--depth-1",
  "hd-party-card__item--depth-2",
  "hd-party-card__item--depth-3",
] as const;

/** Each location's depth in its tree (the list comes depth first). */
const depthsOf = (
  addresses: readonly ContactAddress[]
): Map<string, number> => {
  const depths = new Map<string, number>();
  for (const address of addresses)
    depths.set(
      address.id,
      address.parentId === null ? 0 : (depths.get(address.parentId) ?? -1) + 1
    );
  return depths;
};

const Row = ({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}): ReactElement => (
  <div className="hd-party-card__row">
    <dt>{label}</dt>
    <dd>{children}</dd>
  </div>
);

/**
 * A contact's card: who they are and their parent account, the balance of each of their
 * accounts and the limit, movements, people (with their period), the location tree, bonds with
 * other contacts and notes.
 */
const ContactCard = ({
  contact,
  balances,
  risk = null,
  statement = null,
  notes = [],
  tags = [],
  groupName,
  actions,
  tab,
  onTabChange,
  onOpenMovement,
  onAddPerson,
  onEditPerson,
  onAddAddress,
  onEditAddress,
  onAddLink,
  onEditLink,
  onAddNote,
  testId,
}: ContactCardProps): ReactElement => {
  const texts = usePartyTexts();
  const ui = texts.ui;
  const columns = texts.columns;
  const accountName = (balance: Balance): string =>
    contact.accounts.find((account) => account.id === balance.accountId)
      ?.name ?? balance.currency;
  const contactTags = tags.filter((tag) => contact.tagIds.includes(tag.id));
  const place = [contact.address, contact.district, contact.city].filter(
    (part) => part !== ""
  );
  const depths = depthsOf(contact.addresses);
  const periodOf = ({ startsOn, endsOn }: Period): string | null =>
    startsOn === null && endsOn === null
      ? null
      : fillText(ui.period, {
          from: startsOn === null ? ui.sinceStart : formatDay(startsOn),
          to: endsOn === null ? ui.openEnded : formatDay(endsOn),
        });

  const addButton = (
    label: string,
    onClick: (() => void) | undefined
  ): ReactNode =>
    onClick === undefined ? null : (
      <Button type="button" variant={UIVariant.SECONDARY} onClick={onClick}>
        {label}
      </Button>
    );

  const summary = (
    <div className="hd-party-card__summary">
      <dl className="hd-party-card__facts">
        <Row label={columns.taxNumber}>
          {[contact.taxOffice, contact.taxNumber]
            .filter((part) => part !== "")
            .join(" / ")}
        </Row>
        <Row label={columns.phone}>{contact.phone}</Row>
        <Row label={columns.email}>{contact.email}</Row>
        {contact.preferredChannel === "" ? null : (
          <Row label={columns.preferredChannel}>
            {texts.channels[contact.preferredChannel]}
          </Row>
        )}
        {contact.source === "" ? null : (
          <Row label={columns.source}>{contact.source}</Row>
        )}
        <Row label={columns.address}>{place.join(", ")}</Row>
        {contact.parent === null || contact.parentKind === null ? null : (
          <Row label={ui.parentAccount}>
            {contact.parent.name} ({parentKindLabel(contact.parentKind, texts)})
          </Row>
        )}
        <Row label={ui.dueRule}>{dueRuleLabel(contact.dueRule, texts)}</Row>
        <Row label={ui.eInvoiceStatus}>
          {texts.eInvoiceStatuses[contact.eInvoiceStatus]}
          {contact.eInvoiceAlias === "" ? "" : ` (${contact.eInvoiceAlias})`}
        </Row>
        {groupName === undefined ? null : (
          <Row label={columns.group}>{groupName}</Row>
        )}
        {contact.notes === "" ? null : (
          <Row label={columns.notes}>{contact.notes}</Row>
        )}
      </dl>
      <section className="hd-party-card__balances" aria-label={ui.balances}>
        <h3 className="hd-party-card__heading">{ui.balances}</h3>
        {balances.length === 0 ? (
          <p className="hd-party-card__empty">{ui.noBalance}</p>
        ) : (
          <dl className="hd-party-card__facts">
            {balances.map((balance) => (
              <Row key={balance.accountId} label={accountName(balance)}>
                <Amount
                  value={balance.balance}
                  currency={balance.currency}
                  isSigned
                />
                {balance.overdueDebit > 0 ? (
                  <span className="hd-party-card__overdue">
                    {ui.overdue}:{" "}
                    {formatMoney(balance.overdueDebit, balance.currency)}
                  </span>
                ) : null}
              </Row>
            ))}
          </dl>
        )}
        {risk === null || risk.limit === null ? null : (
          <dl className="hd-party-card__facts">
            <Row label={ui.creditLimit}>
              <Amount value={risk.limit} currency={risk.currency} />
            </Row>
            <Row label={ui.available}>
              <span
                className={risk.exceeded ? "hd-party-card__overdue" : undefined}
              >
                {formatMoney(risk.available, risk.currency)}
              </span>
            </Row>
          </dl>
        )}
      </section>
    </div>
  );

  const persons = (
    <div className="hd-party-card__list">
      {addButton(ui.newPerson, onAddPerson)}
      {contact.persons.length === 0 ? (
        <p className="hd-party-card__empty">{ui.noPersons}</p>
      ) : (
        <ul>
          {contact.persons.map((person) => (
            <li key={person.id} className="hd-party-card__item">
              <strong>{person.name}</strong>
              <span>
                {[person.title, person.phone, person.email]
                  .filter((part) => part !== "")
                  .join(" · ")}
              </span>
              {periodOf(person) === null ? null : (
                <span className="hd-party-card__muted">{periodOf(person)}</span>
              )}
              {person.isReconciliation ? (
                <Badge tone="info">{ui.reconciliationContact}</Badge>
              ) : null}
              {person.isInvoice ? (
                <Badge tone="info">{ui.invoiceContact}</Badge>
              ) : null}
              {onEditPerson === undefined ? null : (
                <Button
                  type="button"
                  variant={UIVariant.GHOST}
                  onClick={() => onEditPerson(person.id)}
                >
                  {ui.edit}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  const addresses = (
    <div className="hd-party-card__list">
      {addButton(ui.newAddress, onAddAddress)}
      {contact.addresses.length === 0 ? (
        <p className="hd-party-card__empty">{ui.noAddresses}</p>
      ) : (
        <ul>
          {contact.addresses.map((address) => (
            <li
              key={address.id}
              className={[
                "hd-party-card__item",
                DEPTH_CLASSES[Math.min(depths.get(address.id) as number, 3)],
              ]
                .filter((name) => name !== "")
                .join(" ")}
            >
              <strong>{address.label}</strong>
              <span>
                {[
                  address.address,
                  address.neighborhood,
                  address.district,
                  address.city,
                ]
                  .filter((part) => part !== "")
                  .join(", ")}
              </span>
              {address.region === "" ? null : (
                <span className="hd-party-card__muted">
                  {ui.region}: {address.region}
                </span>
              )}
              {address.accessNote === "" ? null : (
                <span className="hd-party-card__muted">
                  {ui.accessNote}: {address.accessNote}
                </span>
              )}
              {address.isDelivery ? (
                <Badge tone="info">{ui.deliveryAddress}</Badge>
              ) : null}
              {address.isInvoice ? (
                <Badge tone="info">{ui.invoiceAddress}</Badge>
              ) : null}
              {onEditAddress === undefined ? null : (
                <Button
                  type="button"
                  variant={UIVariant.GHOST}
                  onClick={() => onEditAddress(address.id)}
                >
                  {ui.edit}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  const links = (
    <div className="hd-party-card__list">
      {addButton(ui.newLink, onAddLink)}
      {contact.links.length === 0 ? (
        <p className="hd-party-card__empty">{ui.noLinks}</p>
      ) : (
        <ul>
          {contact.links.map((link) => (
            <li key={link.id} className="hd-party-card__item">
              <strong>{link.otherName}</strong>
              <Badge tone="neutral">{linkKindLabel(link.kind, texts)}</Badge>
              {periodOf(link) === null ? null : (
                <span className="hd-party-card__muted">{periodOf(link)}</span>
              )}
              {link.notify ? <Badge tone="info">{ui.notified}</Badge> : null}
              {link.note === "" ? null : <span>{link.note}</span>}
              {onEditLink === undefined ? null : (
                <Button
                  type="button"
                  variant={UIVariant.GHOST}
                  onClick={() => onEditLink(link.id)}
                >
                  {ui.edit}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  const noteList = (
    <div className="hd-party-card__list">
      {addButton(ui.newNote, onAddNote)}
      {notes.length === 0 ? (
        <p className="hd-party-card__empty">{ui.noNotes}</p>
      ) : (
        <ul>
          {notes.map((note) => (
            <li key={note.id} className="hd-party-card__item">
              <span className="hd-party-card__muted">{formatDay(note.at)}</span>
              <span>{note.text}</span>
              {note.promiseDate === null ? null : (
                <Badge tone="warning">
                  {ui.promise}: {formatDay(note.promiseDate)}
                  {note.promiseAmount === null
                    ? ""
                    : ` · ${formatMoney(note.promiseAmount, note.currency)}`}
                </Badge>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  return (
    <article className="hd-party-card" data-testid={testId}>
      <header className="hd-party-card__head">
        <div className="hd-party-card__title">
          <h2>{contact.name}</h2>
          <span className="hd-party-card__muted">{contact.code}</span>
          <Badge tone="neutral">{texts.kinds[contact.kind]}</Badge>
          {contact.status === "passive" ? (
            <Badge tone="neutral">{texts.statuses.passive}</Badge>
          ) : null}
          {contactTags.map((tag) => (
            <Badge key={tag.id} tone={badgeToneOf(tag.tone)}>
              {tag.name}
            </Badge>
          ))}
        </div>
        {actions === undefined ? null : (
          <div className="hd-party-card__actions">{actions}</div>
        )}
      </header>
      <Tabs
        ariaLabel={contact.name}
        {...(tab === undefined
          ? { defaultTabId: "summary" }
          : { activeId: tab })}
        onChange={(id) => onTabChange?.(id as ContactCardTab)}
        items={[
          { id: "summary", label: ui.summary, content: summary },
          {
            id: "movements",
            label: ui.movements,
            content:
              statement === null ? (
                <p className="hd-party-card__empty">{ui.noMovements}</p>
              ) : (
                <div className="hd-party-card__ledger">
                  <LedgerTable statement={statement} onOpen={onOpenMovement} />
                </div>
              ),
          },
          {
            id: "persons",
            label: ui.persons,
            count: contact.persons.length,
            content: persons,
          },
          {
            id: "addresses",
            label: ui.addresses,
            count: contact.addresses.length,
            content: addresses,
          },
          {
            id: "links",
            label: ui.links,
            count: contact.links.length,
            content: links,
          },
          {
            id: "notes",
            label: ui.notesTab,
            count: notes.length,
            content: noteList,
          },
        ]}
      />
    </article>
  );
};

export type { ContactCardProps, ContactCardTab };
export { ContactCard };
