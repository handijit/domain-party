import { buildTree } from "@handijitcom/data";
import type { TreeNode } from "@handijitcom/data";
import { createTree } from "@handijitcom/data/sqlite";
import {
  partyError,
  isMovementKindName,
  normalizeCoordinates,
} from "@handijitcom/domain-party";
import type {
  AddressId,
  ContactAddress,
  ContactAddressInput,
  ContactId,
  FieldIssue,
  PartyError,
} from "@handijitcom/domain-party";

import { assertVersion, invalid } from "./account-store";
import type { StoreContext } from "./context";
import type { Readers } from "./readers";
import { type AddressRow, toAddress } from "./rows";
import type { AddressesApi } from "./store-types";

/** The rows of a tree, depth first: each followed by those under it. */
const flatten = <T>(nodes: readonly TreeNode<T>[]): T[] =>
  nodes.flatMap((node) => [node.row, ...flatten(node.children)]);

/**
 * A contact's locations (lokasyon ağacı, servis X8): further addresses, each under another of
 * the same contact's (a flat under its building) or at the top, with the neighbourhood, a
 * region, coordinates and an access note. The tree rule is `@handijitcom/data`'s (catalog Ç16).
 */
const createLocationStore = (
  ctx: StoreContext,
  readers: Readers
): AddressesApi => {
  const { get, all, texts, stores } = ctx;
  const errors = texts.errors;
  const tree = createTree(ctx.data.db, { table: "party_contact_address" });

  const notFound = (): PartyError => partyError(texts, "addressNotFound");

  const liveRow = (id: string): AddressRow | undefined =>
    get<AddressRow>(
      "SELECT * FROM party_contact_address WHERE id = ? AND deleted_at IS NULL",
      id
    );

  const treeOf = (contactId: ContactId): TreeNode<ContactAddress>[] =>
    buildTree(
      all<AddressRow>(
        "SELECT * FROM party_contact_address WHERE contact_id = ? AND deleted_at IS NULL ORDER BY created_at, id",
        contactId
      ).map(toAddress),
      { id: (address) => address.id, parent: (address) => address.parentId }
    );

  const save = (input: ContactAddressInput): ContactAddress =>
    ctx.transaction(() => {
      const version = assertVersion("addresses.save", input);
      readers.requireContact(input.contactId);
      if (version !== null) {
        const row = liveRow(input.id as string);
        if (row === undefined || row.contact_id !== input.contactId)
          throw notFound();
      }
      const issues: FieldIssue[] = [];
      const address = input.address.trim();
      if (address === "")
        issues.push({ field: "address", message: errors.addressRequired });
      const coordinates = normalizeCoordinates(input.coordinates ?? "");
      if (coordinates === null)
        issues.push({
          field: "coordinates",
          message: errors.coordinatesInvalid,
        });
      const kind = (input.kind ?? "").trim();
      if (kind !== "" && !isMovementKindName(kind))
        issues.push({ field: "kind", message: errors.locationKindInvalid });
      const parentId = input.parentId ?? null;
      if (parentId !== null) {
        const parent = liveRow(parentId);
        if (parent === undefined || parent.contact_id !== input.contactId)
          issues.push({
            field: "parentId",
            message: errors.addressParentMissing,
          });
        else if (
          version !== null &&
          tree.wouldCycle(input.id as string, parentId)
        )
          issues.push({ field: "parentId", message: errors.addressCycle });
      }
      if (issues.length > 0) throw invalid(issues);
      const values = {
        parent_id: parentId,
        label: input.label.trim(),
        address,
        neighborhood: (input.neighborhood ?? "").trim(),
        district: (input.district ?? "").trim(),
        city: (input.city ?? "").trim(),
        country: (input.country ?? "TR").trim().toUpperCase(),
        postal_code: (input.postalCode ?? "").trim(),
        region: (input.region ?? "").trim(),
        coordinates,
        access_note: (input.accessNote ?? "").trim(),
        is_delivery: input.isDelivery === true,
        is_invoice: input.isInvoice === true,
        kind,
      };
      const row =
        version === null
          ? stores.address.insert({ contact_id: input.contactId, ...values })
          : stores.address.update(input.id as AddressId, version, values);
      return toAddress(row as AddressRow);
    });

  const remove = (id: AddressId, version: number): void =>
    ctx.transaction(() => {
      if (liveRow(id) === undefined) throw notFound();
      if (tree.descendants(id).length > 0)
        throw partyError(texts, "addressHasChildren");
      if (
        get(
          "SELECT 1 AS found FROM party_contact_person WHERE location_id = ? AND deleted_at IS NULL LIMIT 1",
          id
        ) !== undefined
      )
        throw partyError(texts, "addressHasPersons");
      stores.address.remove(id, version);
    });

  const restore = (id: AddressId, version: number): ContactAddress =>
    ctx.transaction(() => {
      const row = get<AddressRow>(
        "SELECT * FROM party_contact_address WHERE id = ?",
        id
      );
      if (row === undefined) throw notFound();
      const restored = stores.address.restore(id, version) as AddressRow;
      readers.requireContact(row.contact_id as ContactId);
      if (row.parent_id !== null && liveRow(row.parent_id) === undefined)
        throw invalid([
          { field: "parentId", message: errors.addressParentMissing },
        ]);
      return toAddress(restored);
    });

  return {
    list: (contactId) => flatten(treeOf(contactId)),
    tree: treeOf,
    get: (id) => {
      const row = liveRow(id);
      return row === undefined ? null : toAddress(row);
    },
    save,
    remove,
    restore,
  };
};

export { createLocationStore };
