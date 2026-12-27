import { Form } from "@remix-run/react";

type Community = {
  id: string;
  name: string;
  isArchived: boolean;
  archivedByAdmin: boolean;
};

function IntentButton({
  community,
  intent,
  label,
  confirmMessage,
  className,
}: {
  community: Community;
  intent: "archive" | "restore";
  label: string;
  confirmMessage: string;
  className: string;
}) {
  return (
    <Form
      method="post"
      action={`/admin/communities/${community.id}`}
      onSubmit={(event) => {
        if (!confirm(confirmMessage)) event.preventDefault();
      }}
    >
      <input type="hidden" name="intent" value={intent} />
      <button type="submit" className={`text-sm font-medium ${className}`}>
        {label}
      </button>
    </Form>
  );
}

/** Admin-only buttons that archive or restore a community. */
export default function ArchiveCommunityForm({
  community,
}: {
  community: Community;
}) {
  const dangerClassName = "text-danger-600 hover:text-danger-800";

  if (!community.isArchived) {
    return (
      <IntentButton
        community={community}
        intent="archive"
        label="Archive"
        confirmMessage={`Archive ${community.name}? Members will lose access to it until an admin restores it.`}
        className={dangerClassName}
      />
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-4">
      {community.archivedByAdmin ? null : (
        <IntentButton
          community={community}
          intent="archive"
          label="Block owner restore"
          confirmMessage={`${community.name} was archived by its owner. Stop the owner from restoring it?`}
          className={dangerClassName}
        />
      )}
      <IntentButton
        community={community}
        intent="restore"
        label="Restore"
        confirmMessage={`Restore ${community.name}?`}
        className="text-primary-600 hover:text-primary-800"
      />
    </div>
  );
}
