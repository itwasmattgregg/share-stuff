import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json, redirect } from "@remix-run/node";
import {
  Form,
  Link,
  useActionData,
  useLoaderData,
  useOutlet,
} from "@remix-run/react";
import { useEffect, useRef } from "react";

import Layout from "~/components/Layout";
import type { ReportTarget } from "~/models/report.server";
import {
  canReportTarget,
  createReport,
  getReportableTargets,
} from "~/models/report.server";
import { requireUserId } from "~/session.server";
import { submitButtonClassName, useIsSubmitting } from "~/utils/form-submission";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const userId = await requireUserId(request);
  const { communities, members } = await getReportableTargets({ userId });

  // Other pages can link here with ?communityId= or ?userId= to preselect.
  const { searchParams } = new URL(request.url);
  const communityId = searchParams.get("communityId");
  const memberId = searchParams.get("userId");
  let defaultTarget = "";
  if (memberId && members.some((member) => member.id === memberId)) {
    defaultTarget = `USER:${memberId}`;
  } else if (
    communityId &&
    communities.some((community) => community.id === communityId)
  ) {
    defaultTarget = `COMMUNITY:${communityId}`;
  }

  return json({ communities, members, defaultTarget });
};

/** Parses the form's `COMMUNITY:<id>` / `USER:<id>` option values. */
function parseTarget(value: string): ReportTarget | null {
  const match = value.match(/^(COMMUNITY|USER):(.+)$/);
  return match
    ? { reportType: match[1] as ReportTarget["reportType"], targetId: match[2] }
    : null;
}

export const action = async ({ request }: ActionFunctionArgs) => {
  const userId = await requireUserId(request);

  const formData = await request.formData();
  const reason = formData.get("reason");
  const description = formData.get("description");
  const evidence = formData.get("evidence");

  // An absent field means the same as choosing "Something else".
  const targetValue = formData.get("target") ?? "GENERAL";

  const errors: { target?: string; reason?: string; description?: string } = {};

  let target: ReportTarget | null = null;
  if (targetValue !== "GENERAL") {
    target = typeof targetValue === "string" ? parseTarget(targetValue) : null;
    if (!target || !(await canReportTarget({ userId, target }))) {
      errors.target = "Please choose what you are reporting";
    }
  }

  if (!reason || typeof reason !== "string") {
    errors.reason = "Please select a reason";
  }

  if (!description || typeof description !== "string" || description.trim().length === 0) {
    errors.description = "Please provide a description";
  }

  if (Object.keys(errors).length > 0) {
    return json({ errors }, { status: 400 });
  }

  await createReport({
    ...target,
    reason: reason as string,
    description: description as string,
    evidence: typeof evidence === "string" ? evidence : undefined,
    reporterId: userId,
  });

  return redirect("/report/success");
};

export default function ReportPage() {
  // /report/success is a child of this route and replaces the form.
  const outlet = useOutlet();
  return <Layout>{outlet ?? <ReportForm />}</Layout>;
}

function ReportForm() {
  const { communities, members, defaultTarget } =
    useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const isSubmitting = useIsSubmitting();
  const targetRef = useRef<HTMLSelectElement>(null);
  const reasonRef = useRef<HTMLSelectElement>(null);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (actionData?.errors?.target) {
      targetRef.current?.focus();
    } else if (actionData?.errors?.reason) {
      reasonRef.current?.focus();
    } else if (actionData?.errors?.description) {
      descriptionRef.current?.focus();
    }
  }, [actionData]);

  const reportReasons = [
    "Harassment or bullying",
    "Discrimination or hate speech",
    "Commercial activity (buying/selling)",
    "Spam or unsolicited messages",
    "Dangerous or illegal items",
    "Fraud or misrepresentation",
    "Inappropriate content",
    "Violation of community rules",
    "Other",
  ];

  return (
    <div className="max-w-4xl mx-auto px-4 py-8">
      <div className="mb-8">
        <h1 className="text-4xl font-bold text-gray-900 mb-4">
          Report a Violation
        </h1>
        <p className="text-xl text-gray-600">
          Help us maintain a safe and respectful community by reporting
          violations of our community guidelines.
        </p>
      </div>

      <div className="bg-warning-50 border border-warning-200 rounded-lg p-6 mb-8">
        <h2 className="text-lg font-semibold text-warning-900 mb-2">
          Before You Report
        </h2>
        <ul className="text-warning-800 space-y-1">
          <li>
            • Make sure the behavior violates our{" "}
            <Link to="/guidelines" className="underline">
              Community Guidelines
            </Link>
          </li>
          <li>
            • For community-specific issues, consider contacting the community
            creator first
          </li>
          <li>• Provide specific details about what happened and when</li>
          <li>• Reports are reviewed by platform administrators</li>
        </ul>
      </div>

      <Form method="post" className="space-y-6">
        <div>
          <label
            htmlFor="target"
            className="block text-sm font-medium text-gray-700 mb-2"
          >
            Who or what are you reporting? *
          </label>
          <select
            ref={targetRef}
            id="target"
            name="target"
            required
            defaultValue={defaultTarget}
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-lg"
            aria-invalid={actionData?.errors?.target ? true : undefined}
            aria-describedby={
              actionData?.errors?.target ? "target-error" : undefined
            }
          >
            <option value="">Select a community or member</option>
            {communities.length > 0 ? (
              <optgroup label="Your communities">
                {communities.map((community) => (
                  <option key={community.id} value={`COMMUNITY:${community.id}`}>
                    {community.label}
                  </option>
                ))}
              </optgroup>
            ) : null}
            {members.length > 0 ? (
              <optgroup label="Members of your communities">
                {members.map((member) => (
                  <option key={member.id} value={`USER:${member.id}`}>
                    {member.label}
                  </option>
                ))}
              </optgroup>
            ) : null}
            <option value="GENERAL">Something else</option>
          </select>
          {actionData?.errors?.target && (
            <div className="pt-1 text-danger-700" id="target-error">
              {actionData.errors.target}
            </div>
          )}
        </div>

        <div>
          <label
            htmlFor="reason"
            className="block text-sm font-medium text-gray-700 mb-2"
          >
            What type of violation are you reporting? *
          </label>
          <select
            ref={reasonRef}
            id="reason"
            name="reason"
            required
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-lg"
            aria-invalid={actionData?.errors?.reason ? true : undefined}
          >
            <option value="">Select a violation type</option>
            {reportReasons.map((reason) => (
              <option key={reason} value={reason}>
                {reason}
              </option>
            ))}
          </select>
          {actionData?.errors?.reason && (
            <div className="pt-1 text-danger-700">{actionData.errors.reason}</div>
          )}
        </div>

        <div>
          <label
            htmlFor="description"
            className="block text-sm font-medium text-gray-700 mb-2"
          >
            Please describe what happened *
          </label>
          <textarea
            ref={descriptionRef}
            id="description"
            name="description"
            rows={6}
            required
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-lg"
            placeholder="Provide specific details about the incident, including what was said or done, when it happened, and any relevant context..."
            aria-invalid={actionData?.errors?.description ? true : undefined}
          />
          {actionData?.errors?.description && (
            <div className="pt-1 text-danger-700">
              {actionData.errors.description}
            </div>
          )}
        </div>

        <div>
          <label
            htmlFor="evidence"
            className="block text-sm font-medium text-gray-700 mb-2"
          >
            Additional Evidence (Optional)
          </label>
          <textarea
            id="evidence"
            name="evidence"
            rows={3}
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-lg"
            placeholder="Links, dates, or quotes that support your report..."
          />
          <p className="mt-1 text-sm text-gray-500">
            Text only. If you have screenshots, mention them here so an
            administrator can ask you for them.
          </p>
        </div>

        <div className="bg-primary-50 border border-primary-200 rounded-lg p-4">
          <h3 className="text-sm font-medium text-primary-900 mb-2">
            What happens next?
          </h3>
          <ul className="text-sm text-primary-800 space-y-1">
            <li>• Your report will be reviewed by platform administrators</li>
            <li>• We may contact you for additional information</li>
            <li>
              • They can suspend accounts and archive communities that break our
              guidelines
            </li>
          </ul>
        </div>

        <div className="flex justify-end space-x-3">
          <Link
            to="/communities"
            className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            Cancel
          </Link>
          <button
            type="submit"
            disabled={isSubmitting}
            className={submitButtonClassName(
              "rounded-md bg-danger-600 px-4 py-2 text-sm font-medium text-white hover:bg-danger-700"
            )}
          >
            {isSubmitting ? "Submitting…" : "Submit Report"}
          </button>
        </div>
      </Form>
    </div>
  );
}
