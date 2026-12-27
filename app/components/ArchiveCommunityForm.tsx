import { Form } from "@remix-run/react";

/** Admin-only button that archives or restores a community. */
export default function ArchiveCommunityForm({
  community,
}: {
  community: { id: string; name: string; isArchived: boolean };
}) {
  const confirmMessage = community.isArchived
    ? `Restore ${community.name}?`
    : `Archive ${community.name}? Members will lose access to it until it is restored.`;

  return (
    <Form
      method="post"
      action={`/admin/communities/${community.id}`}
      onSubmit={(event) => {
        if (!confirm(confirmMessage)) event.preventDefault();
      }}
    >
      <input
        type="hidden"
        name="intent"
        value={community.isArchived ? "restore" : "archive"}
      />
      <button
        type="submit"
        className={`text-sm font-medium ${
          community.isArchived
            ? "text-primary-600 hover:text-primary-800"
            : "text-danger-600 hover:text-danger-800"
        }`}
      >
        {community.isArchived ? "Restore" : "Archive"}
      </button>
    </Form>
  );
}
