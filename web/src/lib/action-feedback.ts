/** Reviewed public guidance. Never render database diagnostic text. */
export const actionFeedback = {
  SCHEDULE_CONFLICT: "The vehicle or technician already has an overlapping appointment. Choose another time or assignment.",
  INVALID_TRANSITION: "This status change is not allowed from the current state. Refresh the available actions.",
  FINANCIAL_LOCK: "This record is closed or financially locked and cannot be changed.",
  INSUFFICIENT_STOCK: "There is not enough stock for the entered parts quantities. Review inventory and quantities before retrying.",
  RELATED_STATE_CONFLICT: "A related record is not in the required state. Check the appointment and unfinished repairs.",
  FINANCIAL_TOTAL: "The document total must match its lines before approval or finalization. Review the lines and update the total.",
  DUPLICATE_RECORD: "A record with the same unique value already exists. Check the VIN, part number, parent document or line number.",
  INVALID_REFERENCE: "A selected related record is no longer available. Refresh the selections before saving.",
} as const;
export type ActionReason = keyof typeof actionFeedback;
