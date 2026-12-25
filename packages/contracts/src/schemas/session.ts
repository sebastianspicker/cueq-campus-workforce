/** Who is signed in and what the screens may offer. */
import { z } from 'zod';
import { IdSchema, UserIdentitySchema } from './common.js';
import { HrCapabilitySchema } from './employment.js';

export const UserProfileSchema = UserIdentitySchema.extend({
  email: z.string().email(),
  role: z.enum([
    'EMPLOYEE',
    'TEAM_LEAD',
    'SHIFT_PLANNER',
    'HR',
    'PAYROLL',
    'ADMIN',
    'DATA_PROTECTION',
    'WORKS_COUNCIL',
  ]),
  /** Empty for people without a current appointment: no unit, never every unit. */
  organizationUnitId: IdSchema.or(z.literal('')),
  firstName: z.string(),
  lastName: z.string(),
  /** Rights in force in any scope; what they cover is decided per request. */
  capabilities: z.array(HrCapabilitySchema),
  /** Named as somebody's supervisor: decides their requests, whatever the role. */
  supervises: z.boolean(),
});
export type UserProfile = z.infer<typeof UserProfileSchema>;
