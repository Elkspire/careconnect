import type { ClaimStatus } from "@careconnect/shared-types";

/** Still waiting on the payer. */
export const OPEN_CLAIMS: readonly ClaimStatus[] = ["submitted", "in_review", "query_raised", "approved"];
