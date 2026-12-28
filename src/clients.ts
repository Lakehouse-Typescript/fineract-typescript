import { type DateInput, type Format, parts } from "./dates.js";
import { enumValue, type ActionInput, type Account } from "./common.js";
import { flag, office, optional, requireThat, state, text } from "./errors.js";
import { Table, type Store, result, type Entity } from "./storage.js";

export interface ClientInput extends Format {
  firstname?: string;
  middlename?: string;
  lastname?: string;
  fullname?: string;
  externalId?: string;
  accountNo?: string;
  officeId?: number;
  active?: boolean;
  activationDate?: DateInput;
  submittedOnDate?: DateInput;
  emailAddress?: string;
  mobileNo?: string;
  dateOfBirth?: DateInput;
}
interface Client extends Entity {
  accountNo: string;
  firstname?: string;
  middlename?: string;
  lastname?: string;
  fullname?: string;
  mobileNo?: string;
  emailAddress?: string;
  dateOfBirth?: string;
  status: number;
  submitted: string;
  activated?: string;
  closed?: string;
}
function applyFields(client: Client, input: ClientInput, db: Store) {
  office(input.officeId);
  for (const k of [
    "externalId",
    "firstname",
    "middlename",
    "lastname",
    "fullname",
    "mobileNo",
    "emailAddress",
  ] as const) {
    if (input[k] !== undefined) client[k] = optional(input[k], k);
  }
  if (client.fullname) {
    requireThat(
      !client.firstname && !client.lastname && !client.middlename,
      "Supply a full name or separate name fields.",
      "fullname",
    );
  } else {
    text(client.firstname, "firstname");
    text(client.lastname, "lastname");
  }
  if (input.dateOfBirth !== undefined)
    client.dateOfBirth = db.when(input.dateOfBirth, "dateOfBirth", input.dateFormat);
  requireThat(
    !client.dateOfBirth || client.dateOfBirth <= client.submitted,
    "Birth date must precede enrollment.",
    "dateOfBirth",
  );
  if (client.emailAddress)
    requireThat(
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(client.emailAddress),
      "Invalid email address.",
      "emailAddress",
    );
}
export class Clients {
  private readonly rows: Table<Client>;
  /** @internal */
  constructor(private readonly db: Store) {
    this.rows = new Table(db, "client", (r) => r.accountNo);
  }
  private view(c: Client) {
    const active = c.status === 300;
    const label = c.status === 100 ? "Pending" : active ? "Active" : "Closed";
    const displayName = c.fullname ?? [c.firstname, c.middlename, c.lastname].filter(Boolean).join(" ");
    const activationDate = c.activated ? parts(c.activated) : undefined;
    return {
      id: c.id,
      accountNo: c.accountNo,
      externalId: c.externalId,
      officeId: 1,
      officeName: "Head Office",
      firstname: c.firstname,
      middlename: c.middlename,
      lastname: c.lastname,
      fullname: c.fullname,
      displayName,
      active,
      activationDate,
      mobileNo: c.mobileNo,
      emailAddress: c.emailAddress,
      dateOfBirth: c.dateOfBirth ? parts(c.dateOfBirth) : undefined,
      status: enumValue(c.status, "clientStatusType." + label.toLowerCase(), label),
      timeline: {
        submittedOnDate: parts(c.submitted),
        activatedOnDate: activationDate,
        closedOnDate: c.closed ? parts(c.closed) : undefined,
      },
    };
  }
  create(input: ClientInput) {
    return this.db.tx(() => {
      const row = this.rows.insert((id) => {
        const active = flag(input.active);
        const activated = active
          ? this.db.when(input.activationDate, "activationDate", input.dateFormat)
          : undefined;
        requireThat(
          active || input.activationDate === undefined,
          "Pending clients can be activated using the activate command.",
          "activationDate",
        );
        const submitted = this.db.when(
          input.submittedOnDate ?? activated,
          "submittedOnDate",
          input.dateFormat,
        );
        requireThat(
          !activated || submitted <= activated,
          "Activation must follow submission.",
          "activationDate",
        );
        const client: Client = {
          id,
          accountNo: optional(input.accountNo, "accountNo") ?? String(id).padStart(9, "0"),
          status: active ? 300 : 100,
          submitted,
          activated,
        };
        applyFields(client, input, this.db);
        return client;
      });
      return result(row.id, { clientId: row.id, resourceExternalId: row.externalId });
    });
  }
  get(id: number) {
    return this.view(this.rows.get(id));
  }
  byExternalId(value: string) {
    return this.view(this.rows.external(value));
  }
  list() {
    return this.rows.all().map((c) => this.view(c));
  }
  /** @internal */
  activeSince(id: number) {
    const c = this.rows.get(id);
    state(c.status === 300 && c.activated, "An active client is required.");
    return c.activated;
  }
  update(id: number, input: ClientInput) {
    return this.db.tx(() => {
      const c = this.rows.get(id);
      state(c.status !== 600, "This client is closed.");
      requireThat(
        input.active === undefined &&
          input.activationDate === undefined &&
          input.submittedOnDate === undefined &&
          input.accountNo === undefined,
        "Use a lifecycle command for status changes. Account numbers and submission dates are fixed.",
      );
      applyFields(c, input, this.db);
      this.rows.save(c);
      return result(c.id, { clientId: c.id, resourceExternalId: c.externalId, changes: { ...input } });
    });
  }
  activate(id: number, input: ActionInput = {}) {
    return this.db.tx(() => {
      const c = this.rows.get(id);
      state(c.status === 100, "Only pending clients can be activated.");
      c.activated = this.db.when(
        input.activationDate ?? input.activatedOnDate,
        "activationDate",
        input.dateFormat,
        c.submitted,
      );
      c.status = 300;
      this.rows.save(c);
      return result(c.id, { clientId: c.id, changes: { activationDate: parts(c.activated), active: true } });
    });
  }
  close(id: number, input: ActionInput = {}) {
    return this.db.tx(() => {
      const c = this.rows.get(id);
      state(c.status === 300, "Only active clients can be closed.");
      let earliest = c.activated!;
      for (const kind of ["savings", "loan"]) {
        for (const a of new Table<Account>(this.db, kind).all(c.id)) {
          state(a.status >= 400, "Close the client's open accounts first.");
          if (a.closed && a.closed > earliest) earliest = a.closed;
        }
      }
      c.closed = this.db.when(
        input.closureDate ?? input.closedOnDate,
        "closureDate",
        input.dateFormat,
        earliest,
      );
      c.status = 600;
      this.rows.save(c);
      return result(c.id, { clientId: c.id, changes: { closureDate: parts(c.closed) } });
    });
  }
  delete(id: number) {
    return this.db.tx(() => {
      const c = this.rows.get(id);
      state(c.status === 100, "Only pending clients can be deleted.");
      this.rows.remove(c.id);
      return result(c.id, { clientId: c.id });
    });
  }
}
