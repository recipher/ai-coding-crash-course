// One-off: set enrollments.completedAt for enrollments whose course was
// already fully completed before completion was recorded. Safe to re-run.
import { backfillEnrollmentCompletions } from "../app/services/enrollmentService";

const updated = backfillEnrollmentCompletions();
console.log(`Backfilled completedAt on ${updated} enrollment(s).`);
