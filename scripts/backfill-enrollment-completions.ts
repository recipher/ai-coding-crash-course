// One-off: set enrollments.completedAt for courses finished before the app
// started recording it. Safe to run more than once.
//   npm run db:backfill-completions
import { backfillEnrollmentCompletions } from "../app/services/progressService";

const updated = backfillEnrollmentCompletions();
console.log(`Backfilled completedAt on ${updated} enrollment(s).`);
