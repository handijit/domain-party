import { isPartyError } from "../../lib/index";

/** What a refused call says: a party refusal's code, reason and fields, else the error's name and code. */
const refusal = (work: () => unknown): unknown => {
  try {
    work();
  } catch (error) {
    if (isPartyError(error))
      return {
        code: error.code,
        ...(error.details?.["reason"] === undefined
          ? {}
          : { reason: error.details["reason"] }),
        ...(error.fields.length === 0
          ? {}
          : { fields: error.fields.map((issue) => issue.field) }),
      };
    return {
      name: (error as Error).name,
      code: (error as { code?: string }).code,
    };
  }
  return "no refusal";
};

export { refusal };
