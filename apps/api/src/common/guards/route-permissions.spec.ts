import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RequestMethod, type Type } from '@nestjs/common';
import {
  GUARDS_METADATA,
  INTERCEPTORS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import {
  ASSIGNABLE_STAFF_ROLES,
  type ClinicStaffRole,
  ROLE_PERMISSION_CEILING,
  ROLE_PERMISSION_OFF_BY_DEFAULT,
  type StaffPermissionKey,
} from '@careconnect/shared-types';
import {
  CLINIC_PERMISSION_KEY,
  CLINIC_ROLES_KEY,
} from '../decorators/require-clinic-role.decorator';
import { AUDIT_KEY, type AuditMeta } from '../decorators/audit.decorator';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { AuditLogInterceptor } from '../interceptors/audit-log.interceptor';
import { AdminGuard } from './admin.guard';
import { CronSecretGuard } from './cron-secret.guard';
import { EXTERNAL_CRONS } from '../../modules/cron/external-crons';

/**
 * Who may call what, read straight off the controllers. Adding a route, or
 * changing who can reach one, has to change the tables below as well. The
 * controllers are found on disk, so a new one can't be missed.
 */

interface Route {
  name: string;
  isPublic: boolean;
  isAdmin: boolean;
  isCron: boolean;
  roles: ClinicStaffRole[];
  permissions: StaffPermissionKey[];
  audit?: AuditMeta;
  /** @Audit() does nothing on its own. */
  hasAuditInterceptor: boolean;
}

const SRC = join(__dirname, '../..');

function loadControllers(): Type[] {
  return readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.controller.ts'))
    .flatMap((file) =>
      Object.values(
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require(join(SRC, file)) as Record<string, unknown>,
      ),
    )
    .filter(
      (value): value is Type =>
        typeof value === 'function' &&
        Reflect.hasMetadata(PATH_METADATA, value),
    );
}

function routesOf(controller: Type): Route[] {
  const reflector = new Reflector();
  const prototype = controller.prototype as Record<string, unknown>;
  return Object.getOwnPropertyNames(prototype)
    .map((key) => prototype[key])
    .filter(
      (handler): handler is () => unknown =>
        typeof handler === 'function' &&
        Reflect.hasMetadata(METHOD_METADATA, handler),
    )
    .map((handler) => {
      const own = <T>(key: string) =>
        reflector.getAllAndOverride<T | undefined>(key, [handler, controller]);
      const guards = [controller, handler].flatMap(
        (target) =>
          (Reflect.getMetadata(GUARDS_METADATA, target) as unknown[]) ?? [],
      );
      const method = Reflect.getMetadata(
        METHOD_METADATA,
        handler,
      ) as RequestMethod;
      const path = [controller, handler]
        .map((target) => Reflect.getMetadata(PATH_METADATA, target) as string)
        .flatMap((part) => part.split('/'))
        .filter(Boolean)
        .join('/');
      return {
        name: `${RequestMethod[method]} /${path}`,
        isPublic: own<boolean>(IS_PUBLIC_KEY) ?? false,
        isAdmin: guards.includes(AdminGuard),
        isCron: guards.includes(CronSecretGuard),
        roles: own<ClinicStaffRole[]>(CLINIC_ROLES_KEY) ?? [],
        permissions: own<StaffPermissionKey[]>(CLINIC_PERMISSION_KEY) ?? [],
        audit: reflector.get<AuditMeta | undefined>(AUDIT_KEY, handler),
        hasAuditInterceptor: [controller, handler].some((target) =>
          (
            (Reflect.getMetadata(INTERCEPTORS_METADATA, target) as
              unknown[] | undefined) ?? []
          ).includes(AuditLogInterceptor),
        ),
      };
    });
}

const routes = loadControllers().flatMap(routesOf);
const names = (matching: Route[]) => matching.map((r) => r.name).sort();

const PUBLIC_ROUTES = [
  'GET /auth/check-role',
  'GET /booking/availability',
  'GET /directory/practitioners',
  'GET /directory/practitioners/:slug',
  'GET /directory/specialties',
  'GET /health',
  'GET /notifications/push/vapid-public-key',
  // The sandbox wallet's stand-in for the patient's phone; the unguessable
  // reference is the permission, and it's gone unless the sandbox is on.
  'GET /payments/sandbox/:ref',
  'GET /practitioners/:practitionerId/reviews',
  'GET /shares/view/:token',
  // The video sandbox's signalling: the call token is the permission, and
  // it's gone unless the sandbox is the provider.
  'GET /video/sandbox/signals',
  // The key in the link is the permission: tokens only, no patient details.
  'GET /waiting-room/:key',
  'POST /payments/sandbox/:ref/approve',
  // The sandbox's stand-in for the card provider's page, for paying in the app.
  'POST /payments/sandbox/:ref/card',
  'POST /payments/sandbox/:ref/decline',
  // Payment gateways' answers: signed by the gateway instead.
  'POST /payments/webhooks/:provider',
  // A caregiver's answer to a request to record, or stopping it: their call
  // token is the permission, as for the signalling.
  'POST /video/call/recordings/:recordingId/consent',
  'POST /video/call/recordings/:recordingId/withdraw',
  'POST /video/call/transcripts/:transcriptId/consent',
  'POST /video/call/transcripts/:transcriptId/lines',
  'POST /video/call/transcripts/:transcriptId/stop',
  // The link texted to a caregiver is the permission to join the call.
  'POST /video/guests/session',
  'POST /video/sandbox/signals',
  // The link in a visit summary's SMS, with the patient's year of birth.
  'POST /visit-summaries/open',
];

const OWNER_ONLY = 'owner only';
const SCHEDULE = 'manageSchedule';
const VIEW = 'viewRecords';
const EDIT = 'editRecords';
const PATIENT_LOOKUP = 'viewRecords | manageSchedule';
const BILLING = 'billingPayments';
const CHAT = 'messagePatients';
const ANY_STAFF = 'viewRecords | manageSchedule | billingPayments';

const C = '/clinics/:clinicId';
const PATIENT = `${C}/patients/:patientId`;
const FAMILY = `${PATIENT}/family/:familyMemberId`;
const VITALS = `${C}/appointments/:appointmentId/vitals`;
const NOTE = `${C}/clinical-notes/:appointmentId`;

/**
 * Route -> the permissions that let staff in (any one of them), or
 * OWNER_ONLY for the owner's practice settings.
 */
const CLINIC_ROUTES: Record<string, string> = {
  [`GET ${C}/practitioner-config`]: OWNER_ONLY,
  [`PUT ${C}/practitioner-config`]: OWNER_ONLY,
  [`POST ${C}/leave`]: OWNER_ONLY,
  // One-off blocks in a doctor's diary: whoever runs the schedule.
  [`GET ${C}/schedule-blocks`]: SCHEDULE,
  [`POST ${C}/schedule-blocks`]: SCHEDULE,
  [`DELETE ${C}/schedule-blocks/:blockId`]: SCHEDULE,
  [`GET ${C}/analytics`]: OWNER_ONLY,
  [`GET ${C}/alert-rules`]: OWNER_ONLY,
  [`POST ${C}/alert-rules`]: OWNER_ONLY,
  [`PUT ${C}/alert-rules/defaults`]: OWNER_ONLY,
  [`PUT ${C}/alert-rules/:ruleId`]: OWNER_ONLY,
  [`DELETE ${C}/alert-rules/:ruleId`]: OWNER_ONLY,
  [`GET ${C}/security-settings`]: OWNER_ONLY,
  [`PUT ${C}/security-settings`]: OWNER_ONLY,
  [`GET ${C}/audit-log`]: OWNER_ONLY,

  [`GET ${C}/staff`]: 'manageTeam',
  [`POST ${C}/staff`]: 'manageTeam',
  [`DELETE ${C}/staff/:staffId`]: 'manageTeam',
  [`DELETE ${C}/staff/:staffId/second-step`]: 'manageTeam',
  [`GET ${C}/patient-assignments`]: 'manageTeam',
  [`POST ${C}/patient-assignments`]: 'manageTeam',
  [`DELETE ${C}/patient-assignments/:assignmentId`]: 'manageTeam',

  [`GET ${C}/dashboard`]: PATIENT_LOOKUP,
  [`PUT ${C}/dashboard/widgets`]: PATIENT_LOOKUP,
  // Tasks: anyone on the team; the service decides whose they see.
  [`GET ${C}/tasks`]: ANY_STAFF,
  [`GET ${C}/tasks/assignees`]: ANY_STAFF,
  [`POST ${C}/tasks`]: ANY_STAFF,
  [`PUT ${C}/tasks/:taskId`]: ANY_STAFF,
  [`POST ${C}/tasks/:taskId/done`]: ANY_STAFF,
  [`DELETE ${C}/tasks/:taskId`]: ANY_STAFF,
  [`GET ${PATIENT}/tasks`]: VIEW,
  [`GET ${FAMILY}/tasks`]: VIEW,
  [`GET ${C}/today`]: SCHEDULE,
  [`GET ${C}/waitlist`]: SCHEDULE,
  [`POST ${C}/check-in`]: SCHEDULE,
  [`POST ${C}/appointments/:appointmentId/token-email`]: SCHEDULE,
  [`POST ${C}/appointments/:appointmentId/stage`]: SCHEDULE,
  [`GET ${C}/doctors/status`]: SCHEDULE,
  [`GET ${C}/tv-link`]: SCHEDULE,
  [`POST ${C}/tv-link`]: SCHEDULE,
  [`POST ${C}/doctors/:practitionerId/status`]: SCHEDULE,
  [`POST ${C}/doctors/:practitionerId/notify-delay`]: 'messagePatients',
  [`GET ${C}/delivery-problems`]: 'messagePatients',
  [`GET ${C}/scheduled-emails`]: 'messagePatients',
  [`GET ${C}/scheduled-emails/recipients`]: 'messagePatients',
  [`GET ${C}/scheduled-emails/:id`]: 'messagePatients',
  [`POST ${C}/scheduled-emails`]: 'messagePatients',
  [`POST ${C}/scheduled-emails/:id/cancel`]: 'messagePatients',
  [`GET ${C}/schedule`]: SCHEDULE,
  [`GET ${C}/appointments`]: SCHEDULE,
  [`POST ${C}/appointments`]: SCHEDULE,
  [`POST ${C}/appointments/:appointmentId/no-show`]: SCHEDULE,
  [`GET ${C}/appointment-requests`]: 'acceptAppointmentRequests',
  [`POST ${C}/appointment-requests/:appointmentId/accept`]:
    'acceptAppointmentRequests',
  [`POST ${C}/appointment-requests/:appointmentId/decline`]:
    'acceptAppointmentRequests',

  // Billing: the desk takes payments; prices, discounts and cover are the owner's.
  [`GET ${C}/billing/settings`]: BILLING,
  [`POST ${C}/billing/services`]: OWNER_ONLY,
  [`PUT ${C}/billing/services/:serviceId`]: OWNER_ONLY,
  [`DELETE ${C}/billing/services/:serviceId`]: OWNER_ONLY,
  [`POST ${C}/billing/discounts`]: OWNER_ONLY,
  [`DELETE ${C}/billing/discounts/:discountId`]: OWNER_ONLY,
  [`PUT ${C}/billing/cover-rules`]: OWNER_ONLY,
  [`PUT ${C}/billing/details`]: OWNER_ONLY,
  [`GET ${C}/billing/desk`]: BILLING,
  [`GET ${C}/day-close`]: BILLING,
  [`POST ${C}/day-close`]: BILLING,
  [`POST ${C}/day-close/reopen`]: OWNER_ONLY,
  [`POST ${C}/appointments/:appointmentId/invoice`]: BILLING,
  [`GET ${C}/invoices/:invoiceId`]: BILLING,
  [`PUT ${C}/invoices/:invoiceId`]: BILLING,
  [`POST ${C}/invoices/:invoiceId/items`]: BILLING,
  [`DELETE ${C}/invoices/:invoiceId/items/:itemId`]: BILLING,
  [`POST ${C}/invoices/:invoiceId/settle`]: BILLING,
  [`POST ${C}/invoices/:invoiceId/payments/:paymentId/send`]: BILLING,
  [`POST ${C}/invoices/:invoiceId/payments/:paymentId/refund`]: BILLING,
  [`POST ${C}/invoices/:invoiceId/payment-requests`]: BILLING,
  [`GET ${C}/payment-requests/:requestId`]: BILLING,
  [`POST ${C}/payment-requests/:requestId/cancel`]: BILLING,
  [`GET ${C}/claims`]: BILLING,
  [`PUT ${C}/claims/:claimId`]: BILLING,

  [`GET ${C}/patients`]: PATIENT_LOOKUP,
  [`GET ${PATIENT}`]: PATIENT_LOOKUP,
  [`GET ${FAMILY}`]: PATIENT_LOOKUP,
  // Acuity, primary doctor, discharge: clinical. CNIC: front desk too.
  [`GET ${C}/primary-doctors`]: EDIT,
  // Duplicates: everyone who sees the list sees them; front desk and clinical staff merge.
  [`GET ${C}/patients/duplicates`]: PATIENT_LOOKUP,
  // Each person's own; filters only.
  [`GET ${C}/patient-searches`]: PATIENT_LOOKUP,
  [`POST ${C}/patient-searches`]: PATIENT_LOOKUP,
  [`DELETE ${C}/patient-searches/:searchId`]: PATIENT_LOOKUP,
  // The patients list: registering, favourites, export, the side panel's vitals.
  [`POST ${C}/patients`]: 'manageSchedule | editRecords',
  [`PUT ${C}/patients/favorites`]: PATIENT_LOOKUP,
  [`DELETE ${C}/patients/favorites`]: PATIENT_LOOKUP,
  [`GET ${C}/patients/export`]: 'exportData',
  [`GET ${PATIENT}/vitals/latest`]: VIEW,
  [`GET ${FAMILY}/vitals/latest`]: VIEW,
  [`POST ${C}/patient-merges`]: 'manageSchedule | editRecords',
  [`DELETE ${C}/patient-merges/:mergeId`]: 'manageSchedule | editRecords',
  [`POST ${C}/patient-duplicates/dismissals`]: 'manageSchedule | editRecords',
  [`PUT ${PATIENT}/care`]: EDIT,
  [`PUT ${FAMILY}/care`]: EDIT,
  [`PUT ${PATIENT}/identity`]: 'manageSchedule | editRecords',
  [`PUT ${FAMILY}/identity`]: 'manageSchedule | editRecords',

  [`GET ${PATIENT}/timeline`]: VIEW,
  [`GET ${FAMILY}/timeline`]: VIEW,
  [`GET ${PATIENT}/records`]: VIEW,
  [`GET ${FAMILY}/records`]: VIEW,
  [`GET ${C}/records/:recordId/signed-url`]: VIEW,
  [`GET ${PATIENT}/medical-summary`]: VIEW,
  [`PUT ${PATIENT}/medical-summary`]: EDIT,
  [`GET ${FAMILY}/medical-summary`]: VIEW,
  [`PUT ${FAMILY}/medical-summary`]: EDIT,
  [`PUT ${PATIENT}/vital-targets`]: EDIT,
  [`PUT ${FAMILY}/vital-targets`]: EDIT,
  [`GET ${PATIENT}/medications`]: VIEW,
  [`GET ${FAMILY}/medications`]: VIEW,
  [`POST ${PATIENT}/medications`]: EDIT,
  [`POST ${FAMILY}/medications`]: EDIT,
  [`GET ${PATIENT}/lab-reports`]: VIEW,
  [`GET ${FAMILY}/lab-reports`]: VIEW,
  [`POST ${PATIENT}/lab-reports`]: EDIT,
  [`POST ${FAMILY}/lab-reports`]: EDIT,
  [`PUT ${PATIENT}/lab-reports/:reportId`]: EDIT,
  [`PUT ${FAMILY}/lab-reports/:reportId`]: EDIT,
  [`DELETE ${PATIENT}/lab-reports/:reportId`]: EDIT,
  [`DELETE ${FAMILY}/lab-reports/:reportId`]: EDIT,
  [`GET ${C}/medications/awaiting-confirmation`]: 'signWithoutCosign',
  [`POST ${PATIENT}/medications/:medicationId/confirm`]: 'signWithoutCosign',
  [`POST ${FAMILY}/medications/:medicationId/confirm`]: 'signWithoutCosign',
  [`POST ${PATIENT}/medications/:medicationId/stop`]: EDIT,
  [`POST ${FAMILY}/medications/:medicationId/stop`]: EDIT,

  [`GET ${VITALS}`]: VIEW,
  [`PUT ${VITALS}`]: EDIT,
  [`GET ${C}/vital-alerts`]: EDIT,
  [`GET ${C}/vital-alerts/acknowledged`]: EDIT,
  [`POST ${C}/vital-alerts/:alertId/acknowledge`]: EDIT,
  [`GET ${C}/appointments/recent`]: EDIT,
  [`POST ${C}/records`]: EDIT,

  [`POST ${C}/clinical-notes`]: EDIT,
  [`GET ${NOTE}`]: VIEW,
  [`PATCH ${NOTE}`]: EDIT,
  [`POST ${NOTE}/sign`]: EDIT,
  [`GET ${C}/note-templates`]: EDIT,
  [`POST ${C}/note-templates`]: EDIT,
  [`PUT ${C}/note-templates/:templateId`]: EDIT,
  [`DELETE ${C}/note-templates/:templateId`]: EDIT,
  [`GET ${NOTE}/allergies`]: VIEW,
  [`GET ${NOTE}/pre-visit-form`]: VIEW,
  [`GET ${NOTE}/prescription`]: VIEW,
  [`GET ${NOTE}/current-medicines`]: VIEW,
  [`GET ${C}/icd10`]: EDIT,
  [`POST ${NOTE}/prescription`]: 'writePrescriptions',
  // Co-signing junior doctors' prescriptions is the owner's.
  [`GET ${C}/clinical-notes/awaiting-cosign`]: OWNER_ONLY,
  [`POST ${NOTE}/prescription/cosign`]: OWNER_ONLY,
  [`POST ${NOTE}/prescription/return`]: OWNER_ONLY,
  [`GET ${C}/clinical-notes/cosign-queue`]: 'writePrescriptions',
  [`GET ${NOTE}/summary`]: VIEW,
  [`POST ${NOTE}/summary`]: EDIT,
  [`GET ${C}/appointments/:appointmentId/recordings`]: VIEW,
  [`GET ${C}/appointments/:appointmentId/recordings/:recordingId/url`]: VIEW,
  [`GET ${C}/appointments/:appointmentId/transcripts`]: VIEW,
  [`GET ${C}/appointments/:appointmentId/soap-draft`]: VIEW,
  [`POST ${C}/appointments/:appointmentId/soap-draft`]: EDIT,
  [`POST ${C}/appointments/:appointmentId/soap-draft/accept`]: EDIT,
  // Turning AI notes on at a branch, and their usage, are the owner's.
  [`GET ${C}/ai-notes`]: OWNER_ONLY,
  [`PUT ${C}/ai-notes`]: OWNER_ONLY,

  // Secure chat: the clinic's shared inbox.
  [`GET ${C}/chats`]: CHAT,
  [`GET ${C}/chats/unread`]: CHAT,
  [`GET ${C}/chats/:id`]: CHAT,
  [`GET ${C}/chats/:id/messages`]: CHAT,
  [`POST ${C}/chats/:id/messages`]: CHAT,
  [`GET ${C}/chats/:id/messages/:messageId/file`]: CHAT,
  [`POST ${C}/chats/:id/accept`]: CHAT,
  [`POST ${C}/chats/:id/decline`]: CHAT,
  [`POST ${C}/chats/:id/close`]: CHAT,
  [`POST ${C}/chats/:id/reopen`]: CHAT,
  [`POST ${C}/chats/:id/read`]: CHAT,

  [`GET ${C}/quiet-hours`]: OWNER_ONLY,
  [`PUT ${C}/quiet-hours`]: OWNER_ONLY,
};

const isClinicRoute = (r: Route) =>
  r.roles.length > 0 || r.permissions.length > 0;

/** Routes a role can reach with every permission in its ceiling on. */
const reachableBy = (role: keyof typeof ROLE_PERMISSION_CEILING) =>
  routes.filter((r) =>
    r.permissions.some((p) => ROLE_PERMISSION_CEILING[role].includes(p)),
  );

/** Route -> what it leaves in the audit log. */
const AUDITED_ROUTES: Record<string, string> = {
  [`GET ${C}/tasks`]: 'view tasks',
  [`GET ${PATIENT}/tasks`]: 'view tasks',
  [`GET ${FAMILY}/tasks`]: 'view tasks',
  [`POST ${C}/tasks`]: 'create task',
  [`PUT ${C}/tasks/:taskId`]: 'update task',
  [`POST ${C}/tasks/:taskId/done`]: 'update task_done',
  [`DELETE ${C}/tasks/:taskId`]: 'delete task',
  [`GET ${PATIENT}/timeline`]: 'view patient_timeline',
  [`GET ${FAMILY}/timeline`]: 'view patient_timeline',
  [`GET ${PATIENT}/records`]: 'view patient_record',
  [`GET ${FAMILY}/records`]: 'view patient_record',
  [`PUT ${PATIENT}/vital-targets`]: 'update vital_targets',
  [`PUT ${FAMILY}/vital-targets`]: 'update vital_targets',
  [`GET ${C}/records/:recordId/signed-url`]: 'view patient_record',
  [`POST ${C}/records`]: 'create patient_record',
  [`GET ${PATIENT}/medical-summary`]: 'view medical_summary',
  [`PUT ${PATIENT}/medical-summary`]: 'update medical_summary',
  [`GET ${FAMILY}/medical-summary`]: 'view medical_summary',
  [`PUT ${FAMILY}/medical-summary`]: 'update medical_summary',
  [`GET ${PATIENT}/medications`]: 'view medications',
  [`GET ${FAMILY}/medications`]: 'view medications',
  [`GET ${PATIENT}/lab-reports`]: 'view lab_reports',
  [`GET ${FAMILY}/lab-reports`]: 'view lab_reports',
  [`POST ${PATIENT}/lab-reports`]: 'create lab_report',
  [`POST ${FAMILY}/lab-reports`]: 'create lab_report',
  [`PUT ${PATIENT}/lab-reports/:reportId`]: 'update lab_report',
  [`PUT ${FAMILY}/lab-reports/:reportId`]: 'update lab_report',
  [`DELETE ${PATIENT}/lab-reports/:reportId`]: 'delete lab_report',
  [`DELETE ${FAMILY}/lab-reports/:reportId`]: 'delete lab_report',
  [`POST ${PATIENT}/medications`]: 'create medication',
  [`POST ${FAMILY}/medications`]: 'create medication',
  [`POST ${PATIENT}/medications/:medicationId/confirm`]: 'update medication',
  [`POST ${FAMILY}/medications/:medicationId/confirm`]: 'update medication',
  [`POST ${PATIENT}/medications/:medicationId/stop`]: 'update medication',
  [`POST ${FAMILY}/medications/:medicationId/stop`]: 'update medication',
  [`GET ${VITALS}`]: 'view vitals',
  [`PUT ${VITALS}`]: 'update vitals',
  [`GET ${C}/vital-alerts`]: 'view vital_alerts',
  [`GET ${C}/vital-alerts/acknowledged`]: 'view vital_alerts',
  [`POST ${C}/alert-rules`]: 'create alert_rule',
  [`PUT ${C}/alert-rules/defaults`]: 'update alert_rule',
  [`PUT ${C}/alert-rules/:ruleId`]: 'update alert_rule',
  [`DELETE ${C}/alert-rules/:ruleId`]: 'delete alert_rule',
  [`POST ${C}/scheduled-emails`]: 'create scheduled_email',
  [`POST ${C}/scheduled-emails/:id/cancel`]: 'update scheduled_email',
  [`POST ${C}/vital-alerts/:alertId/acknowledge`]: 'update vital_alert',
  [`GET ${PATIENT}/vitals/latest`]: 'view vitals',
  [`GET ${FAMILY}/vitals/latest`]: 'view vitals',
  [`PUT ${PATIENT}/care`]: 'update patient_care',
  [`PUT ${FAMILY}/care`]: 'update patient_care',
  [`PUT ${PATIENT}/identity`]: 'update patient_identity',
  [`PUT ${FAMILY}/identity`]: 'update patient_identity',

  [`POST ${C}/clinical-notes`]: 'create clinical_note',
  [`GET ${NOTE}`]: 'view clinical_note',
  [`PATCH ${NOTE}`]: 'update clinical_note',
  [`POST ${NOTE}/sign`]: 'update clinical_note_signature',
  [`GET ${NOTE}/allergies`]: 'view clinical_note',
  [`GET ${NOTE}/pre-visit-form`]: 'view pre_visit_form',
  [`GET ${NOTE}/prescription`]: 'view clinical_note',
  [`GET ${NOTE}/current-medicines`]: 'view clinical_note',
  [`POST ${NOTE}/prescription`]: 'update prescription',
  [`POST ${NOTE}/prescription/cosign`]: 'update prescription_cosign',
  [`POST ${NOTE}/prescription/return`]: 'update prescription_return',
  [`GET ${C}/clinical-notes/cosign-queue`]: 'view cosign_queue',
  [`GET ${NOTE}/summary`]: 'view visit_summary',
  [`POST ${NOTE}/summary`]: 'update visit_summary',
  [`GET ${C}/appointments/:appointmentId/recordings`]: 'view call_recording',
  [`GET ${C}/appointments/:appointmentId/transcripts`]: 'view call_transcript',
  [`GET ${C}/appointments/:appointmentId/soap-draft`]: 'view soap_draft',
  [`POST ${C}/appointments/:appointmentId/soap-draft`]: 'create soap_draft',
  [`POST ${C}/appointments/:appointmentId/soap-draft/accept`]:
    'update soap_draft_acceptance',
  [`PUT ${C}/ai-notes`]: 'update ai_notes_setting',
  [`GET ${C}/appointments/:appointmentId/recordings/:recordingId/url`]:
    'view call_recording',
  // Opening a conversation and changing it. What's new in one already open
  // isn't (each message would add an entry); its files are recorded by hand
  // before they're sent.
  [`GET ${C}/chats/:id`]: 'view chat',
  [`POST ${C}/chats/:id/messages`]: 'create chat_message',
  [`POST ${C}/chats/:id/accept`]: 'update chat',
  [`POST ${C}/chats/:id/decline`]: 'update chat',
  [`POST ${C}/chats/:id/close`]: 'update chat',
  [`POST ${C}/chats/:id/reopen`]: 'update chat',

  'POST /vault/records': 'create patient_record',
  'GET /vault/records/:id/signed-url': 'view patient_record',
  'DELETE /vault/records/:id': 'delete patient_record',
};

describe('Audited routes', () => {
  it('are exactly these', () => {
    expect(
      Object.fromEntries(
        routes
          .filter((r) => r.audit)
          .map((r) => [r.name, `${r.audit!.action} ${r.audit!.resourceType}`]),
      ),
    ).toEqual(AUDITED_ROUTES);
  });

  it('all have the interceptor, and a role to record', () => {
    for (const route of routes.filter((r) => r.audit)) {
      expect([route.name, route.hasAuditInterceptor]).toEqual([
        route.name,
        true,
      ]);
      // A clinic route's role is whatever membership the guard let in.
      expect([route.name, route.audit!.actorRole !== undefined]).toEqual([
        route.name,
        !isClinicRoute(route),
      ]);
    }
  });

  it('return nothing unrecorded, except a saved draft’s revision and allergy warnings on a saved prescription', () => {
    expect(
      routes
        .filter((r) => r.audit?.alwaysReturn)
        .map((r) => [r.name, r.audit!.alwaysReturn]),
    ).toEqual([
      [`POST ${C}/clinical-notes`, ['revision']],
      [`PATCH ${NOTE}`, ['revision']],
      [`POST ${NOTE}/prescription`, ['allergyWarnings']],
    ]);
  });

  it('include every clinic route that needs a clinical permission', () => {
    const clinical: StaffPermissionKey[] = [
      'viewRecords',
      'editRecords',
      'writePrescriptions',
    ];
    expect(
      names(
        routes.filter(
          (r) =>
            r.permissions.length > 0 &&
            r.permissions.every((p) => clinical.includes(p)) &&
            !r.audit,
        ),
      ),
      // Pickers (names and dates of visits, the practice's doctors) and note
      // templates: nothing about a patient's health.
    ).toEqual([
      `DELETE ${C}/note-templates/:templateId`,
      `GET ${C}/appointments/recent`,
      `GET ${C}/icd10`,
      `GET ${C}/note-templates`,
      `GET ${C}/primary-doctors`,
      `POST ${C}/note-templates`,
      `PUT ${C}/note-templates/:templateId`,
    ]);
  });
});

describe('Route permissions', () => {
  it('only these routes work without signing in', () => {
    expect(names(routes.filter((r) => r.isPublic && !r.isCron))).toEqual(
      PUBLIC_ROUTES,
    );
  });

  it('every /internal route, and nothing else, needs the cron secret', () => {
    const cron = names(routes.filter((r) => r.isCron));
    expect(cron).toEqual([
      'GET /internal/cron/missed-doses',
      'GET /internal/cron/no-shows',
      'GET /internal/cron/notifications',
      'GET /internal/cron/refill-reminders',
      'GET /internal/cron/reminders',
      'GET /internal/cron/reminders-2h',
    ]);
    expect(names(routes.filter((r) => r.name.includes(' /internal')))).toEqual(
      cron,
    );
  });

  it('vercel.json and pg_cron together call exactly the cron routes', () => {
    const { crons } = JSON.parse(
      readFileSync(join(SRC, '../vercel.json'), 'utf8'),
    ) as { crons: Array<{ path: string }> };
    const called = new Set(
      [...crons, ...EXTERNAL_CRONS].map((c) => `GET ${c.path}`),
    );
    expect([...called].sort()).toEqual(names(routes.filter((r) => r.isCron)));
  });

  it('only these clinic routes exist', () => {
    expect(names(routes.filter((r) => r.name.includes(':clinicId')))).toEqual(
      Object.keys(CLINIC_ROUTES).sort(),
    );
  });

  it.each(Object.entries(CLINIC_ROUTES))(
    '%s is limited to the right staff',
    (name, rule) => {
      const route = routes.find((r) => r.name === name)!;
      expect(route.isPublic).toBe(false);
      if (rule === OWNER_ONLY) {
        expect([route.roles, route.permissions]).toEqual([['owner'], []]);
      } else {
        expect([route.roles, route.permissions.join(' | ')]).toEqual([
          [],
          rule,
        ]);
      }
    },
  );

  it('never requires a role or permission where there is no clinic to check it against', () => {
    expect(
      names(
        routes.filter((r) => isClinicRoute(r) && !r.name.includes(':clinicId')),
      ),
    ).toEqual([]);
  });

  it('keeps the team and practice settings with the owner', () => {
    for (const role of ASSIGNABLE_STAFF_ROLES) {
      expect(ROLE_PERMISSION_CEILING[role]).not.toContain('manageTeam');
      expect(ROLE_PERMISSION_CEILING[role]).not.toContain('exportData');
    }
  });

  it('lets only doctors and junior doctors prescribe', () => {
    const prescribers = ASSIGNABLE_STAFF_ROLES.filter((role) =>
      reachableBy(role).some((r) =>
        r.permissions.includes('writePrescriptions'),
      ),
    );
    expect(prescribers).toEqual(['doctor', 'junior_doctor']);
  });

  it('gives receptionists clinical records only through viewRecords, which starts off', () => {
    // Booking requests carry a visit reason, but no records; texting
    // patients (the doctor's delay) sends a message and returns a count.
    const clinical = reachableBy('receptionist').filter(
      (r) =>
        !r.permissions.includes('manageSchedule') &&
        !r.permissions.includes('acceptAppointmentRequests') &&
        !r.permissions.includes('messagePatients') &&
        // Bills name the patient and their MRN, not their records.
        !r.permissions.includes('billingPayments'),
    );
    expect(clinical).not.toEqual([]);
    for (const route of clinical) {
      expect([route.name, route.permissions]).toEqual([
        route.name,
        ['viewRecords'],
      ]);
    }
    expect(ROLE_PERMISSION_OFF_BY_DEFAULT.receptionist).toContain(
      'viewRecords',
    );
  });

  it('gives billing staff the Billing screen, tasks and nothing else', () => {
    expect(names(reachableBy('billing'))).toEqual(
      Object.entries(CLINIC_ROUTES)
        .filter(([, rule]) => rule === BILLING || rule === ANY_STAFF)
        .map(([name]) => name)
        .sort(),
    );
  });

  it('every /admin route, and nothing else, is behind AdminGuard', () => {
    const admin = routes.filter((r) => r.name.includes(' /admin'));
    expect(admin).not.toEqual([]);
    expect(names(routes.filter((r) => r.isAdmin))).toEqual(names(admin));
    expect(names(admin.filter((r) => r.isPublic))).toEqual([]);
  });
});
