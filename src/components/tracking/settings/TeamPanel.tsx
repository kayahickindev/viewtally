import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, Search, UserCheck, UserPlus, Users, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  ROLE_LABEL,
  changeTeamRole,
  fetchTeam,
  inviteTeamMember,
  removeTeamMember,
  type TeamMember,
  type TeamRole,
} from "@/lib/tracking/api/team-client";
import { BRAND } from "@/lib/brand";

const HEAD = "h-10 px-6 text-[10px] font-medium uppercase tracking-[0.5px] text-muted-foreground";
const ACTION =
  "inline-flex items-center gap-1 rounded-sm text-sm font-medium hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Settings > Team: members, role, invite, change role, remove. Only an admin (owner) can write. */
export function TeamPanel({ workspaceId }: { workspaceId: string }) {
  const qc = useQueryClient();
  const key = ["team", workspaceId];
  const team = useQuery({ queryKey: key, queryFn: () => fetchTeam(workspaceId) });
  const [inviting, setInviting] = useState(false);
  const [changing, setChanging] = useState<TeamMember | null>(null);
  const [removing, setRemoving] = useState<TeamMember | null>(null);
  const canManage = team.data?.me.canManage ?? false;
  const canInvite = team.data?.me.canInvite ?? false;
  const members = team.data?.members ?? [];

  const remove = useMutation({
    mutationFn: (m: TeamMember) => removeTeamMember(workspaceId, m.userId),
    onSuccess: (_d, m) => {
      toast.success(`${m.email} removed`);
      setRemoving(null);
      qc.invalidateQueries({ queryKey: key });
    },
    onError: (e) => toast.error("Couldn't remove the member", { description: errorText(e) }),
  });

  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const shown = q ? members.filter((m) => m.email.toLowerCase().includes(q)) : members;
  const active = members.filter((m) => m.status !== "invited").length;
  // The last admin can be neither demoted nor removed (the server answers 409),
  // so neither action is offered on that row.
  const admins = members.filter((m) => m.role === "owner" && m.status !== "invited").length;
  const isLastAdmin = (m: TeamMember) => m.role === "owner" && admins <= 1;

  // The Team tab: a members card, the invite call, an
  // email search and a bordered table with role pills and text actions. The app
  // has no seat plan, so the card counts people instead of billing seats.
  return (
    <section className="space-y-6 p-4 sm:p-8" data-testid="team-panel">
      <div className="space-y-2">
        <h2 className="text-xl font-semibold text-slate-600 dark:text-slate-300">Team Members</h2>
        <p className="text-xs font-medium text-slate-600 dark:text-slate-400">
          Manage your team members and their access
        </p>
      </div>

      {team.isError ? (
        <div role="alert" className="space-y-3 rounded-lg border border-border p-4">
          <p className="text-sm text-destructive">
            Couldn&apos;t load the team: {errorText(team.error)}
          </p>
          <Button size="sm" variant="outline" onClick={() => team.refetch()}>
            Retry
          </Button>
        </div>
      ) : (
        <div className="rounded-lg border border-border p-4" aria-busy={team.isLoading}>
          <div className="flex items-start justify-between gap-3">
            <p className="font-semibold">Members</p>
            {team.data && (
              <p className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                <UserCheck className="h-3 w-3" /> {active} active
              </p>
            )}
          </div>
          {team.data ? (
            <>
              <p
                className="mt-2 flex items-center gap-2 text-xl font-bold"
                data-testid="seat-summary"
              >
                <Users className="h-3.5 w-3.5 text-muted-foreground" />
                {members.length} total {members.length === 1 ? "member" : "members"}
              </p>
              <p className="ml-5.5 mt-1 text-xs text-slate-600 dark:text-slate-400">
                {canManage
                  ? `No seat limit on ${BRAND.name}`
                  : "Only an admin can invite, change roles or remove people."}
              </p>
            </>
          ) : (
            <div className="mt-2 space-y-2" data-testid="team-loading">
              <Skeleton className="h-7 w-44" />
              <Skeleton className="h-4 w-36" />
            </div>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-6">
        <p className="text-xs text-slate-600 dark:text-slate-400">
          Admins invite people, change roles and remove them. Members also track videos and accounts
          and organize collections. Viewers see everything and change nothing.
        </p>
        {canInvite && (
          <Button variant="solid" onClick={() => setInviting(true)}>
            <UserPlus /> Invite Team Member
          </Button>
        )}
      </div>

      <div className="relative w-64">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search by email..."
          aria-label="Search by email"
          className="h-8 pl-8 text-xs md:text-xs"
        />
      </div>

      {!team.isError && (
        <div className="overflow-x-auto rounded-lg border border-border">
          {/* At phone width the table scrolls instead of cutting Role and Actions. */}
          <Table className="min-w-[560px]">
            <TableHeader className="bg-muted/50">
              <TableRow className="hover:bg-transparent">
                <TableHead className={cn(HEAD, "w-1/2")}>Member</TableHead>
                <TableHead className={cn(HEAD, "w-1/4")}>Role</TableHead>
                {canManage && <TableHead className={cn(HEAD, "text-right")}>Actions</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {team.isLoading &&
                [0, 1, 2].map((i) => (
                  <TableRow key={i}>
                    <TableCell colSpan={3} className="px-6 py-3.5">
                      <div className="flex items-center gap-3">
                        <Skeleton className="h-8 w-8 rounded-full" />
                        <Skeleton className="h-4 w-48" />
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              {!team.isLoading && shown.length === 0 && (
                <TableRow>
                  <TableCell colSpan={3} className="px-6 py-4 text-sm text-muted-foreground">
                    No members match &ldquo;{query}&rdquo;
                  </TableCell>
                </TableRow>
              )}
              {shown.map((m) => (
                <TableRow key={m.userId} data-testid="team-row">
                  <TableCell className="px-6 py-3.5">
                    <div className="flex items-center gap-3">
                      <span
                        aria-hidden
                        className={cn(
                          "flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold uppercase text-white",
                          m.role === "owner" ? "bg-purple-600" : "bg-slate-500",
                        )}
                      >
                        {m.email.slice(0, 2)}
                      </span>
                      <span className="min-w-0 truncate text-sm font-medium">{m.email}</span>
                      {m.userId === team.data?.me.userId && (
                        <span className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                          You
                        </span>
                      )}
                      {m.status === "invited" && <Badge variant="outline">Invited</Badge>}
                    </div>
                  </TableCell>
                  <TableCell className="px-6 py-3.5">
                    <span
                      className={cn(
                        "rounded-md px-3 py-1 text-xs font-semibold",
                        m.role === "owner"
                          ? "bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-300"
                          : "bg-muted text-slate-800 dark:text-slate-200",
                      )}
                    >
                      {ROLE_LABEL[m.role]}
                    </span>
                  </TableCell>
                  {canManage && (
                    <TableCell className="px-6 py-3.5 text-right">
                      {!isLastAdmin(m) && (
                        <div className="flex items-center justify-end gap-4">
                          <button
                            type="button"
                            className={cn(ACTION, "text-blue-600 dark:text-blue-400")}
                            onClick={() => setChanging(m)}
                          >
                            Change Role
                          </button>
                          <button
                            type="button"
                            className={cn(ACTION, "text-red-600 dark:text-red-400")}
                            onClick={() => setRemoving(m)}
                          >
                            <X className="h-4 w-4" strokeWidth={3} />
                            Remove User
                          </button>
                        </div>
                      )}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <InviteDialog
        open={inviting}
        onClose={() => setInviting(false)}
        workspaceId={workspaceId}
        onDone={() => qc.invalidateQueries({ queryKey: key })}
      />
      <RoleDialog
        member={changing}
        onClose={() => setChanging(null)}
        workspaceId={workspaceId}
        onDone={() => qc.invalidateQueries({ queryKey: key })}
      />
      <AlertDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.email}?</AlertDialogTitle>
            <AlertDialogDescription>
              They lose access to this workspace. Everything they tracked stays.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (removing) remove.mutate(removing);
              }}
            >
              Remove User
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function RoleSelect({ value, onChange }: { value: TeamRole; onChange: (r: TeamRole) => void }) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as TeamRole)}>
      <SelectTrigger aria-label="Role">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="owner">{ROLE_LABEL.owner}</SelectItem>
        <SelectItem value="member">{ROLE_LABEL.member}</SelectItem>
        <SelectItem value="viewer">{ROLE_LABEL.viewer}</SelectItem>
      </SelectContent>
    </Select>
  );
}

function InviteDialog({
  open,
  onClose,
  workspaceId,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  workspaceId: string;
  onDone: () => void;
}) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<TeamRole>("viewer");
  const invite = useMutation({
    mutationFn: () => inviteTeamMember(workspaceId, email.trim(), role),
    onSuccess: () => {
      toast.success(`${email.trim()} invited`);
      setEmail("");
      onDone();
      onClose();
    },
    onError: (e) => toast.error("Couldn't invite", { description: errorText(e) }),
  });
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Invite Team Member</DialogTitle>
          <DialogDescription>They get an email to sign in.</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            invite.mutate();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="invite-email">Email</Label>
            <Input
              id="invite-email"
              type="email"
              autoComplete="off"
              placeholder="name@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label>Role</Label>
            <RoleSelect value={role} onChange={setRole} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!email.trim() || invite.isPending}>
              {invite.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              Send Invite
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RoleDialog({
  member,
  onClose,
  workspaceId,
  onDone,
}: {
  member: TeamMember | null;
  onClose: () => void;
  workspaceId: string;
  onDone: () => void;
}) {
  const [role, setRole] = useState<TeamRole | null>(null);
  const current = role ?? member?.role ?? "member";
  const save = useMutation({
    mutationFn: () => changeTeamRole(workspaceId, member!.userId, current),
    onSuccess: () => {
      toast.success(`${member!.email} is now ${ROLE_LABEL[current]}`);
      setRole(null);
      onDone();
      onClose();
    },
    onError: (e) => toast.error("Couldn't change the role", { description: errorText(e) }),
  });
  return (
    <Dialog
      open={!!member}
      onOpenChange={(o) => {
        if (!o) {
          setRole(null);
          onClose();
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Change Role</DialogTitle>
          <DialogDescription>{member?.email}</DialogDescription>
        </DialogHeader>
        <RoleSelect value={current} onChange={setRole} />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={current === member?.role || save.isPending}
            onClick={() => save.mutate()}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
