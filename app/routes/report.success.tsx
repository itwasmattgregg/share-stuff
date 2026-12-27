import { Link } from "@remix-run/react";

export default function ReportSuccessPage() {
  return (
    <div className="max-w-2xl mx-auto px-4 py-8 text-center">
      <div className="mb-8">
        <div className="mx-auto flex items-center justify-center h-12 w-12 rounded-full bg-success-100 mb-4">
          <svg
            className="h-6 w-6 text-success-600"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M5 13l4 4L19 7"
            />
          </svg>
        </div>
        <h1 className="text-3xl font-bold text-gray-900 mb-4">
          Report Submitted Successfully
        </h1>
        <p className="text-xl text-gray-600">
          Thank you for helping us maintain a safe and respectful community.
        </p>
      </div>

      <div className="bg-success-50 border border-success-200 rounded-lg p-6 mb-8">
        <h2 className="text-lg font-semibold text-success-900 mb-3">
          What happens next?
        </h2>
        <ul className="text-success-800 space-y-2 text-left">
          <li>
            • Your report has been received and will be reviewed by platform
            administrators
          </li>
          <li>• We may contact you by email if we need more information</li>
          <li>
            • If it breaks our community guidelines, they can suspend the
            person's account or archive the community
          </li>
        </ul>
      </div>

      <div className="bg-primary-50 border border-primary-200 rounded-lg p-6 mb-8">
        <h2 className="text-lg font-semibold text-primary-900 mb-3">
          Need immediate help?
        </h2>
        <p className="text-primary-800 mb-4">
          If you're experiencing harassment or feel unsafe, you can:
        </p>
        <ul className="text-primary-800 space-y-2 text-left">
          <li>
            • Cancel or decline pending requests with that person, starting from
            your{" "}
            <Link to="/lending" className="underline">
              lending page
            </Link>
          </li>
          <li>
            • Leave the community from{" "}
            <Link to="/profile" className="underline">
              your profile
            </Link>
          </li>
          <li>
            • Ask the community's owner to remove the person from the community
          </li>
          <li>• Contact local emergency services if you are in danger</li>
        </ul>
      </div>

      <div className="space-y-4">
        <Link
          to="/communities"
          className="inline-block bg-primary-600 text-white px-6 py-3 rounded-lg font-semibold hover:bg-primary-700"
        >
          Return to Communities
        </Link>
        <div>
          <Link
            to="/guidelines"
            className="text-primary-600 hover:text-primary-800 underline"
          >
            Review Community Guidelines
          </Link>
        </div>
      </div>
    </div>
  );
}

