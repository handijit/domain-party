import {
  formatKurus,
  formatScaled,
  parseDecimal,
  parseKurus,
} from "@handijitcom/app-kit";
import type { Kurus, Pct2 } from "@handijitcom/decimal";
import { currencyLabelOf, isCurrencyCode } from "@handijitcom/tr-codes";
import {
  CONTACT_FIELD_LIMITS,
  CONTACT_KINDS,
  type ContactGroup,
  type ContactInput,
  type DueRule,
  type FieldIssue,
  PREFERRED_CHANNELS,
  type PreferredChannel,
  type Tag,
  validateContact,
} from "@handijitcom/domain-party";
import {
  Button,
  Checkbox,
  Field,
  type FieldChildProps,
  Input,
  SegmentedControl,
  Select,
  Textarea,
  UIVariant,
} from "@handijitcom/ui";
import {
  type FormEvent,
  type ReactElement,
  type ReactNode,
  useState,
} from "react";

import { usePartyTexts } from "./texts-context";

/** Props of `ContactForm`. */
type ContactFormProps = {
  /** The draft; the form changes it only through `onChange`. */
  value: ContactInput;
  onChange: (next: ContactInput) => void;
  /** Called with the draft once it passes `validateContact`; save it with `contacts.save`. */
  onSubmit: (value: ContactInput) => void;
  onCancel?: () => void;
  /** The store's refusal (`PartyError.fields`): code taken, tax number on another card. */
  errors?: readonly FieldIssue[];
  /** Every group, for the group picker. */
  groups?: readonly ContactGroup[];
  /** Every tag, for the tag boxes. */
  tags?: readonly Tag[];
  isSaving?: boolean;
  testId?: string;
};

type DueKind = "none" | DueRule["kind"];

const NO_GROUP = "";

const dueValueOf = (rule: DueRule | null = null): string => {
  if (rule === null) return "";
  return String(rule.kind === "day-of-month" ? rule.day : rule.days);
};

/** The currency an amount of the draft is typed in: its own when it is a known code. */
const currencyOf = (value: ContactInput): string => {
  const currency = (value.currency ?? "TRY").trim().toUpperCase();
  return isCurrencyCode(currency) ? currency : "TRY";
};

/** Reads a typed amount: empty is null, anything unreadable NaN (the validator refuses it). */
const parsedOrNaN = (text: string, currency: string): number | null =>
  text.trim() === "" ? null : (parseKurus(text, currency) ?? Number.NaN);

/** Reads a typed percentage at `Pct2` (12,5 → 1 250); unreadable is NaN. */
const percentOrNaN = (text: string): number =>
  text.trim() === "" ? 0 : (parseDecimal(text, 2) ?? Number.NaN);

/**
 * The contact card's editor: identity, contact details, trade terms and e-document labels,
 * checked by `validateContact` before `onSubmit`, with the store's refusals beside their fields.
 */
const ContactForm = ({
  value,
  onChange,
  onSubmit,
  onCancel,
  errors = [],
  groups = [],
  tags = [],
  isSaving = false,
  testId,
}: ContactFormProps): ReactElement => {
  const texts = usePartyTexts();
  const { ui, columns } = texts;
  const [issues, setIssues] = useState<readonly FieldIssue[]>([]);
  const currency = currencyOf(value);
  const [creditText, setCreditText] = useState(() =>
    value.creditLimit === undefined || value.creditLimit === null
      ? ""
      : formatKurus(value.creditLimit, currency)
  );
  const [discountText, setDiscountText] = useState(() =>
    value.discountRate === undefined || value.discountRate === 0
      ? ""
      : formatScaled(value.discountRate, 2)
  );
  const [dueText, setDueText] = useState(() => dueValueOf(value.dueRule));

  const errorOf = (field: string): string | undefined =>
    [...issues, ...errors].find((issue) => issue.field === field)?.message;
  const set = (patch: Partial<ContactInput>): void =>
    onChange({ ...value, ...patch });
  const entity = value.entity ?? "company";
  const dueKind: DueKind = value.dueRule?.kind ?? "none";

  const dueRuleOf = (kind: DueKind, text: string): DueRule | null => {
    if (kind === "none") return null;
    const number = text.trim() === "" ? 0 : Number(text);
    return kind === "day-of-month"
      ? { kind, day: number }
      : { kind, days: number };
  };

  const text = (
    field: keyof typeof CONTACT_FIELD_LIMITS,
    label: string,
    options: { isRequired?: boolean; isTechnical?: boolean; type?: string } = {}
  ): ReactNode => (
    <Field
      label={label}
      error={errorOf(field)}
      isRequired={options.isRequired}
      requiredLabel={ui.required}
    >
      {(props: FieldChildProps) => (
        <Input
          {...props}
          type={options.type ?? "text"}
          isTechnical={options.isTechnical}
          maxLength={CONTACT_FIELD_LIMITS[field]}
          value={(value[field] as string | null | undefined) ?? ""}
          onChange={(event) => set({ [field]: event.target.value })}
        />
      )}
    </Field>
  );

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const found = validateContact(value, { texts }).issues;
    setIssues(found);
    if (found.length === 0) onSubmit(value);
  };

  return (
    <form
      className="hd-party-form"
      onSubmit={submit}
      noValidate
      data-testid={testId}
    >
      <fieldset className="hd-party-form__section">
        <legend>{ui.sectionIdentity}</legend>
        <Field label={columns.kind} requiredLabel={ui.required} isRequired>
          {(props: FieldChildProps) => (
            <Select<ContactInput["kind"]>
              {...props}
              label={columns.kind}
              value={value.kind}
              onChange={(kind) => set({ kind })}
              options={CONTACT_KINDS.map((kind) => ({
                value: kind,
                label: texts.kinds[kind],
              }))}
            />
          )}
        </Field>
        <Field label={columns.entity}>
          {(props: FieldChildProps) => (
            <SegmentedControl<NonNullable<ContactInput["entity"]>>
              id={props.id}
              label={columns.entity}
              value={entity}
              onChange={(next) => set({ entity: next })}
              options={[
                { value: "company", label: texts.entities.company },
                { value: "person", label: texts.entities.person },
              ]}
            />
          )}
        </Field>
        {text("code", columns.code, { isTechnical: true })}
        {entity === "person" ? (
          <>
            {text("firstName", columns.firstName, { isRequired: true })}
            {text("lastName", columns.lastName, { isRequired: true })}
          </>
        ) : null}
        {text("name", columns.name, { isRequired: entity === "company" })}
        {text("taxOffice", columns.taxOffice)}
        <Field label={columns.taxNumber} error={errorOf("taxNumber")}>
          {(props: FieldChildProps) => (
            <Input
              {...props}
              inputMode="numeric"
              isTechnical
              maxLength={20}
              value={value.taxNumber ?? ""}
              onChange={(event) => set({ taxNumber: event.target.value })}
            />
          )}
        </Field>
        <Field label={columns.status}>
          {(props: FieldChildProps) => (
            <SegmentedControl<NonNullable<ContactInput["status"]>>
              id={props.id}
              label={columns.status}
              value={value.status ?? "active"}
              onChange={(status) => set({ status })}
              options={[
                { value: "active", label: texts.statuses.active },
                { value: "passive", label: texts.statuses.passive },
              ]}
            />
          )}
        </Field>
      </fieldset>

      <fieldset className="hd-party-form__section">
        <legend>{ui.sectionContact}</legend>
        {text("phone", columns.phone, { type: "tel" })}
        {text("email", columns.email, { type: "email" })}
        <Field label={columns.preferredChannel}>
          {(props: FieldChildProps) => (
            <Select<PreferredChannel>
              {...props}
              label={columns.preferredChannel}
              value={value.preferredChannel ?? ""}
              onChange={(preferredChannel) => set({ preferredChannel })}
              options={PREFERRED_CHANNELS.map((channel) => ({
                value: channel,
                label: texts.channels[channel],
              }))}
            />
          )}
        </Field>
        {text("source", columns.source)}
        <Field label={columns.address} error={errorOf("address")}>
          {(props: FieldChildProps) => (
            <Textarea
              {...props}
              rows={2}
              maxLength={CONTACT_FIELD_LIMITS.address}
              value={value.address ?? ""}
              onChange={(event) => set({ address: event.target.value })}
            />
          )}
        </Field>
        {text("district", columns.district)}
        {text("city", columns.city)}
        <Field label={columns.country} error={errorOf("country")}>
          {(props: FieldChildProps) => (
            <Input
              {...props}
              isTechnical
              maxLength={2}
              value={value.country ?? "TR"}
              onChange={(event) =>
                set({ country: event.target.value.toUpperCase() })
              }
            />
          )}
        </Field>
        {text("postalCode", columns.postalCode, { isTechnical: true })}
      </fieldset>

      <fieldset className="hd-party-form__section">
        <legend>{ui.sectionTerms}</legend>
        <Field label={columns.currency} error={errorOf("currency")}>
          {(props: FieldChildProps) => (
            <Input
              {...props}
              isTechnical
              maxLength={10}
              value={value.currency ?? "TRY"}
              onChange={(event) =>
                set({ currency: event.target.value.toUpperCase() })
              }
            />
          )}
        </Field>
        <Field label={ui.dueRule} error={errorOf("dueRule")}>
          {(props: FieldChildProps) => (
            <Select<DueKind>
              {...props}
              label={ui.dueRule}
              value={dueKind}
              onChange={(kind) => set({ dueRule: dueRuleOf(kind, dueText) })}
              options={(
                ["none", "days", "month-end-plus", "day-of-month"] as const
              ).map((kind) => ({
                value: kind,
                label: texts.dueRuleKinds[kind],
              }))}
            />
          )}
        </Field>
        {dueKind === "none" ? null : (
          <Field label={ui.dueValue}>
            {(props: FieldChildProps) => (
              <Input
                {...props}
                inputMode="numeric"
                value={dueText}
                onChange={(event) => {
                  setDueText(event.target.value);
                  set({ dueRule: dueRuleOf(dueKind, event.target.value) });
                }}
              />
            )}
          </Field>
        )}
        <Field label={columns.creditLimit} error={errorOf("creditLimit")}>
          {(props: FieldChildProps) => (
            <Input
              {...props}
              inputMode="decimal"
              suffix={currencyLabelOf(currency)}
              value={creditText}
              onChange={(event) => {
                setCreditText(event.target.value);
                set({
                  creditLimit: parsedOrNaN(
                    event.target.value,
                    currency
                  ) as Kurus | null,
                });
              }}
            />
          )}
        </Field>
        <Field label={ui.riskAction}>
          {(props: FieldChildProps) => (
            <Select<NonNullable<ContactInput["riskAction"]>>
              {...props}
              label={ui.riskAction}
              value={value.riskAction ?? "warn"}
              onChange={(riskAction) => set({ riskAction })}
              options={(["warn", "approve", "block"] as const).map(
                (action) => ({
                  value: action,
                  label: texts.riskActions[action],
                })
              )}
            />
          )}
        </Field>
        <Field label={ui.discountRate} error={errorOf("discountRate")}>
          {(props: FieldChildProps) => (
            <Input
              {...props}
              inputMode="decimal"
              value={discountText}
              onChange={(event) => {
                setDiscountText(event.target.value);
                set({
                  discountRate: percentOrNaN(event.target.value) as Pct2,
                });
              }}
            />
          )}
        </Field>
        <Field label={columns.iban} error={errorOf("iban")}>
          {(props: FieldChildProps) => (
            <Input
              {...props}
              isTechnical
              maxLength={34}
              value={value.iban ?? ""}
              onChange={(event) => set({ iban: event.target.value })}
            />
          )}
        </Field>
        {groups.length === 0 ? null : (
          <Field label={columns.group} error={errorOf("groupId")}>
            {(props: FieldChildProps) => (
              <Select<string>
                {...props}
                label={columns.group}
                value={
                  value.groupId === undefined || value.groupId === null
                    ? NO_GROUP
                    : value.groupId
                }
                onChange={(id) => set({ groupId: id === NO_GROUP ? null : id })}
                options={[
                  { value: NO_GROUP, label: "–" },
                  ...groups.map((group) => ({
                    value: group.id,
                    label: group.name,
                  })),
                ]}
              />
            )}
          </Field>
        )}
        {tags.length === 0 ? null : (
          <div
            className="hd-party-form__tags"
            role="group"
            aria-label={columns.tags}
          >
            {tags.map((tag) => {
              const chosen = value.tagIds ?? [];
              return (
                <Checkbox
                  key={tag.id}
                  label={tag.name}
                  checked={chosen.includes(tag.id)}
                  onChange={(event) =>
                    set({
                      tagIds: event.target.checked
                        ? [...chosen, tag.id]
                        : chosen.filter((id) => id !== tag.id),
                    })
                  }
                />
              );
            })}
          </div>
        )}
      </fieldset>

      <fieldset className="hd-party-form__section">
        <legend>{ui.sectionEDocument}</legend>
        <Field label={ui.eInvoiceStatus}>
          {(props: FieldChildProps) => (
            <Select<NonNullable<ContactInput["eInvoiceStatus"]>>
              {...props}
              label={ui.eInvoiceStatus}
              value={value.eInvoiceStatus ?? "unknown"}
              onChange={(eInvoiceStatus) => set({ eInvoiceStatus })}
              options={(["unknown", "einvoice", "earchive"] as const).map(
                (status) => ({
                  value: status,
                  label: texts.eInvoiceStatuses[status],
                })
              )}
            />
          )}
        </Field>
        {text("eInvoiceAlias", columns.eInvoiceAlias, { isTechnical: true })}
        {text("despatchAlias", columns.despatchAlias, { isTechnical: true })}
      </fieldset>

      <Field label={columns.notes} error={errorOf("notes")}>
        {(props: FieldChildProps) => (
          <Textarea
            {...props}
            rows={3}
            maxLength={CONTACT_FIELD_LIMITS.notes}
            value={value.notes ?? ""}
            onChange={(event) => set({ notes: event.target.value })}
          />
        )}
      </Field>

      <div className="hd-party-form__actions">
        {onCancel === undefined ? null : (
          <Button
            type="button"
            variant={UIVariant.SECONDARY}
            onClick={onCancel}
          >
            {ui.cancel}
          </Button>
        )}
        <Button type="submit" variant={UIVariant.PRIMARY} isLoading={isSaving}>
          {ui.save}
        </Button>
      </div>
    </form>
  );
};

export type { ContactFormProps };
export { ContactForm };
