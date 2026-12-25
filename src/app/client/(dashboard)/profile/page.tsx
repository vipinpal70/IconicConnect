"use client"

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createClient } from "@/src/lib/supabase/client";
import { fetchProfileFresh, invalidateProfileCache } from "@/src/lib/profile-cache";
import { Card, CardContent, CardHeader, CardTitle } from "@/src/components/ui/card";
import { Button } from "@/src/components/ui/button";
import { Input } from "@/src/components/ui/input";
import { Label } from "@/src/components/ui/label";
import { Badge } from "@/src/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from "@/src/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/src/components/ui/select";
import { getUsers, saveUsers, type LabUser } from "@/src/lib/labStore";
import { ClientPriceListModal } from "@/src/components/ClientPriceListModal";
import { addressLine } from "@/src/components/MillingFields";
import type { PriceListEntryFull } from "@/src/lib/price-list-shared";
import type { ServiceType } from "@/src/lib/case-status-mapping";
import { fetchPriceListWithCache, invalidatePriceListCache } from "@/src/lib/price-list-cache";
import { toast } from "sonner";
import {
  Building2, Mail, Phone, MapPin, Plus, Eye, EyeOff,
  Users, KeyRound, Trash2, Settings, User, FileText, Pencil, X, Check
} from "lucide-react";
import { useRouter } from "next/navigation";

interface Profile {
  id: string;
  fullName?: string;
  name?: string;
  title: string;
  email: string;
  phone: string;
  labName: string;
  address: string | null;
  postalCode: string;
  city: string;
  state: string;
  country: string;
  userType?: string;
  role?: string;
  status?: string;
  onBoardedAt?: string;
  /** Sub-users only: the lab they belong to. */
  lab?: {
    labName: string | null;
    fullName: string | null;
    email: string;
    phone: string | null;
    address: string | null;
    postalCode: string | null;
    city: string | null;
    state: string | null;
    country: string | null;
    onBoardedAt: string | null;
  };
}

const ADDRESS_FIELDS = [
  ["address", "Street address"],
  ["city", "City"],
  ["state", "State"],
  ["postalCode", "Postal code"],
  ["country", "Country"],
] as const;
type AddressDraft = Record<(typeof ADDRESS_FIELDS)[number][0], string>;

export default function ProfilePage() {
  const router = useRouter();
  const queryClient = useQueryClient();

  const [profile, setProfile] = useState<Profile | null>(null);
  const [priceListByFlow, setPriceListByFlow] = useState<Partial<Record<ServiceType, PriceListEntryFull[]>>>({});
  const [enabledServiceTypes, setEnabledServiceTypes] = useState<ServiceType[]>([]);
  const [priceListOpen, setPriceListOpen] = useState(false);
  const [refreshingPriceList, setRefreshingPriceList] = useState(false);
  const [users, setUsers] = useState<LabUser[]>([]);

  useEffect(() => {
    const load = async () => {
      try {
        const supabase = createClient();
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) return;

        const data = await fetchProfileFresh();
        if (!data) throw new Error("Failed to fetch profile");
        setProfile(data as any);

        if (data.role !== "subuser") {
          const serviceTypesRes = await fetch("/api/client/service-types");
          const serviceTypesJson = serviceTypesRes.ok ? await serviceTypesRes.json() : null;
          const flows: ServiceType[] = serviceTypesJson?.data?.enabledServiceTypes ?? ["design_only"];
          setEnabledServiceTypes(flows);

          const entries = await Promise.all(
            flows.map(async (flow) => {
              const rows = await fetchPriceListWithCache(data.id, flow);
              // Only ever show services enabled at both the system and
              // client level — matches the same rule the price-list API
              // itself already applies for isActive; isEnabled is
              // client-specific so it's filtered here.
              return [flow, rows.filter((r) => r.isEnabled)] as const;
            })
          );
          setPriceListByFlow(Object.fromEntries(entries));
        }

        if (data.role !== "subuser") {
          const subusersRes = await fetch("/api/client/subusers");
          if (subusersRes.ok) {
            const subusersJson = await subusersRes.json();
            setUsers(subusersJson.data || []);
          }
        }
      } catch (err) {
        console.error("Error loading profile:", err);
      }
    };
    load();
  }, []);

  const handleRefreshPriceList = async () => {
    if (!profile?.id || enabledServiceTypes.length === 0) return;
    setRefreshingPriceList(true);
    try {
      const entries = await Promise.all(
        enabledServiceTypes.map(async (flow) => {
          invalidatePriceListCache(profile.id, flow);
          const res = await fetch(`/api/client/price-list?serviceType=${flow}&refresh=true`, { cache: "no-store" });
          if (!res.ok) throw new Error("Failed to refresh price list");
          const json = await res.json();
          const rows: PriceListEntryFull[] = json?.data ?? [];
          return [flow, rows.filter((r) => r.isEnabled)] as const;
        })
      );
      setPriceListByFlow(Object.fromEntries(entries));
      toast.success("Refreshed");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to refresh price list");
    } finally {
      setRefreshingPriceList(false);
    }
  };

  // Company details are the lab's: for a sub-user that is the owner's record, not their own.
  const company = profile?.lab ?? profile;
  const displayProfile = {
    company: company?.labName || company?.fullName || "—",
    status: profile?.status || "—",
    onboardedAt: company?.onBoardedAt ? new Date(company.onBoardedAt).toLocaleDateString() : "—",
    id: profile?.id || "—",
    location: addressLine(company) || "—",
    email: company?.email || "—",
    phone: company?.phone || "—",
    poc: company?.fullName || "—",
    title: profile?.title || (profile?.role === "admin" ? "Administrator" : profile?.role) || "—",
  };

  const [editingProfile, setEditingProfile] = useState(false);
  const [profileDraft, setProfileDraft] = useState({ fullName: "", phone: "", title: "" });
  const [savingProfile, setSavingProfile] = useState(false);

  const handleEditProfile = () => {
    setProfileDraft({
      fullName: profile?.fullName || profile?.name || "",
      phone: profile?.phone || "",
      title: profile?.title || "",
    });
    setEditingProfile(true);
  };

  const handleSaveProfile = async () => {
    if (!profile?.id) return;
    setSavingProfile(true);
    try {
      const res = await fetch(`/api/admin/members/${profile.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(profileDraft),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || "Failed to update profile");
      setProfile((prev) => prev ? { ...prev, ...profileDraft } : prev);
      invalidateProfileCache();
      queryClient.invalidateQueries({ queryKey: ["my-profile"] });
      toast.success("Profile updated");
      setEditingProfile(false);
    } catch (err: any) {
      toast.error(err.message || "Something went wrong");
    } finally {
      setSavingProfile(false);
    }
  };

  // The lab's address, used for shipping milled cases. Only the lab's owner edits it.
  const [addressDraft, setAddressDraft] = useState<AddressDraft | null>(null);
  const [savingAddress, setSavingAddress] = useState(false);

  const handleSaveAddress = async () => {
    if (!profile?.id || !addressDraft) return;
    setSavingAddress(true);
    try {
      const res = await fetch(`/api/admin/members/${profile.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(addressDraft),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || "Failed to save the address");
      setProfile((prev) => prev ? { ...prev, ...addressDraft } : prev);
      invalidateProfileCache();
      toast.success("Address saved");
      setAddressDraft(null);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setSavingAddress(false);
    }
  };

  const [showPwd, setShowPwd] = useState<Record<string, boolean>>({});
  const [userOpen, setUserOpen] = useState(false);
  const [userDraft, setUserDraft] = useState<Partial<LabUser>>({ role: "Coordinator" });

  const addUser = async () => {
    if (!userDraft.name || !userDraft.username || !userDraft.email) return;
    try {
      const res = await fetch("/api/client/subusers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: userDraft.name,
          username: userDraft.username,
          email: userDraft.email,
          role: userDraft.role || "Coordinator",
          password: userDraft.password,
        }),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || "Failed to create user");
      }
      const { data: u, emailQueued } = await res.json();
      setUsers((prev) => [...prev, u]);
      setUserDraft({ role: "Coordinator" });
      setUserOpen(false);
      if (emailQueued === false) {
        // Reveal the password inline since the automated email didn't go
        // out — this is the only place the new team member's password is
        // otherwise visible.
        setShowPwd((prev) => ({ ...prev, [u.id]: true }));
        toast.warning(`${u.name || u.email} was added, but we couldn't email their credentials — share the password below with them directly.`);
      } else {
        toast.success(`${u.name || u.email} was added and emailed their login credentials.`);
      }
    } catch (err: any) {
      toast.error(err.message || "Failed to create user");
    }
  };

  const removeUser = async (id: string) => {
    if (!confirm("Are you sure you want to remove this user?")) return;
    try {
      const res = await fetch(`/api/client/subusers/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || "Failed to delete user");
      }
      setUsers((prev) => prev.filter((u) => u.id !== id));
    } catch (err: any) {
      alert(err.message || "Failed to remove user");
    }
  };

  return (
    
      <div className="space-y-4 animate-fade-in max-w-5xl mx-auto">
        {/* Header banner */}
        <Card className="shadow-card overflow-hidden border-border/50">
          <div className="gradient-primary h-14" />
          <CardContent className="pt-0 -mt-8 px-4 pb-3.5 flex justify-between items-end flex-wrap gap-3">
            <div className="flex items-end gap-3 pt-6">
              <div className="w-14 h-14 rounded-lg bg-gray-200 border-2 border-gray-300 shadow-card flex items-center justify-center">
                <Building2 className="h-6 w-6 text-primary" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h1 className="text-base font-semibold text-foreground">{displayProfile.company}</h1>
                  <Badge variant="secondary" className="bg-green-100 text-green-700 hover:bg-green-100 border border-green-200 scale-90 origin-left capitalize">
                    {displayProfile.status}
                  </Badge>
                </div>
                <p className="text-[11px] text-muted-foreground">Onboarded {displayProfile.onboardedAt}</p>
              </div>
            </div>

            <div className="flex items-center gap-2 mb-2">
              {profile?.role !== "subuser" && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs font-semibold gap-1.5"
                  onClick={() => setPriceListOpen(true)}
                >
                  <FileText className="h-3.5 w-3.5" />
                  Allocated Price List
                </Button>
              )}

              {profile?.role !== "subuser" && (
                <Button
                  size="sm"
                  className="bg-primary text-primary-foreground hover:bg-[#238c67] h-8 text-xs font-semibold"
                  onClick={() => router.push("/client/preferences")}
                >
                  <Settings className="h-3.5 w-3.5 mr-1" />
                  Preferences
                </Button>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Company Details + Personal Info, side by side */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
        {/* Company Details */}
        <Card className="shadow-card border-border/50">
          <CardHeader className="py-2.5 px-4 bg-muted/20 border-b border-border/50 flex flex-row items-center justify-between">
            <CardTitle className="text-xs font-semibold uppercase text-muted-foreground">Company Details</CardTitle>
            {profile?.role === "client" && !addressDraft && (
              <Button
                size="sm"
                variant="outline"
                className="gap-1.5 h-7 text-xs"
                onClick={() => setAddressDraft({
                  address: profile.address ?? "", city: profile.city ?? "", state: profile.state ?? "",
                  postalCode: profile.postalCode ?? "", country: profile.country ?? "",
                })}
              >
                <Pencil className="h-3 w-3" /> Edit address
              </Button>
            )}
          </CardHeader>
          <CardContent className="p-3.5 space-y-3">
            <Detail icon={<Building2 className="h-3.5 w-3.5" />} label="Company" value={displayProfile.company} />
            {addressDraft ? (
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {ADDRESS_FIELDS.map(([key, label]) => (
                    <div key={key} className={`space-y-1.5 ${key === "address" ? "sm:col-span-2" : ""}`}>
                      <Label htmlFor={`lab-${key}`} className="text-xs font-semibold text-muted-foreground">{label}</Label>
                      <Input id={`lab-${key}`} className="h-8 text-xs" value={addressDraft[key]} onChange={(e) => setAddressDraft({ ...addressDraft, [key]: e.target.value })} />
                    </div>
                  ))}
                </div>
                <p className="text-[11px] text-muted-foreground">Milled cases are shipped here unless a case has its own address.</p>
                <div className="flex gap-2">
                  <Button size="sm" className="h-8 text-xs" onClick={handleSaveAddress} disabled={savingAddress}>{savingAddress ? "Saving..." : "Save"}</Button>
                  <Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => setAddressDraft(null)} disabled={savingAddress}>Cancel</Button>
                </div>
              </div>
            ) : (
              <Detail icon={<MapPin className="h-3.5 w-3.5" />} label="Address" value={displayProfile.location} />
            )}
            <Detail icon={<Mail className="h-3.5 w-3.5" />} label="POC Email" value={displayProfile.email} />
            <Detail icon={<Phone className="h-3.5 w-3.5" />} label="POC Phone" value={displayProfile.phone} />
            <Detail icon={<User className="h-3.5 w-3.5" />} label="Primary POC" value={displayProfile.poc} />
          </CardContent>
        </Card>

        {/* Personal Info — editable by both client and sub-user */}
        <Card className="shadow-card border-border/50">
          <CardHeader className="py-2.5 px-4 bg-muted/20 border-b border-border/50 flex flex-row items-center justify-between">
            <CardTitle className="text-xs font-semibold uppercase text-muted-foreground flex items-center gap-1.5">
              <User className="h-3.5 w-3.5 text-primary" /> Personal Info
            </CardTitle>
            {!editingProfile && (
              <Button size="sm" variant="outline" className="gap-1.5 h-7 text-xs" onClick={handleEditProfile}>
                <Pencil className="h-3 w-3" /> Edit
              </Button>
            )}
          </CardHeader>
          <CardContent className="p-3.5">
            {editingProfile ? (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-muted-foreground">Full Name</Label>
                  <Input
                    className="h-8 text-xs"
                    value={profileDraft.fullName}
                    onChange={(e) => setProfileDraft((d) => ({ ...d, fullName: e.target.value }))}
                    placeholder="Your full name"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-muted-foreground">Phone</Label>
                  <Input
                    className="h-8 text-xs"
                    value={profileDraft.phone}
                    onChange={(e) => setProfileDraft((d) => ({ ...d, phone: e.target.value }))}
                    placeholder="+91 XXXXX XXXXX"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-muted-foreground">Title / Designation</Label>
                  <Input
                    className="h-8 text-xs"
                    value={profileDraft.title}
                    onChange={(e) => setProfileDraft((d) => ({ ...d, title: e.target.value }))}
                    placeholder="e.g. Lab Manager"
                  />
                </div>
                <div className="flex gap-2 pt-1">
                  <Button size="sm" className="h-8 text-xs gap-1.5" onClick={handleSaveProfile} disabled={savingProfile}>
                    <Check className="h-3.5 w-3.5" />
                    {savingProfile ? "Saving..." : "Save"}
                  </Button>
                  <Button size="sm" variant="outline" className="h-8 text-xs gap-1.5" onClick={() => setEditingProfile(false)}>
                    <X className="h-3.5 w-3.5" /> Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <Detail icon={<User className="h-3.5 w-3.5" />} label="Full Name" value={profile?.fullName || profile?.name || "—"} />
                <Detail icon={<Mail className="h-3.5 w-3.5" />} label="Email" value={profile?.email || "—"} />
                <Detail icon={<Phone className="h-3.5 w-3.5" />} label="Phone" value={profile?.phone || "—"} />
                <Detail label="Title" value={profile?.title || "—"} />
              </div>
            )}
          </CardContent>
        </Card>
        </div>

        {/* Users & Credentials — only visible to the parent client */}
        {profile?.role !== "subuser" && <Card className="shadow-card border-border/50">
            <CardHeader className="py-2 px-4 flex flex-row items-center justify-between bg-muted/20 border-b border-border/50">
              <CardTitle className="text-xs font-semibold uppercase text-muted-foreground flex items-center gap-2">
                <Users className="h-3.5 w-3.5 text-primary" /> Users & Credentials
              </CardTitle>
              <Dialog open={userOpen} onOpenChange={setUserOpen}>
                <DialogTrigger asChild>
                  <Button size="sm" className="gap-1.5 h-8 text-xs font-semibold">
                    <Plus className="h-3.5 w-3.5" /> Add user
                  </Button>
                </DialogTrigger>
                <DialogContent className="sm:max-w-md">
                  <DialogHeader><DialogTitle>Add New Lab User</DialogTitle></DialogHeader>
                  <div className="space-y-4 mt-2">
                    <div className="space-y-2"><Label>Full Name</Label><Input value={userDraft.name ?? ""} onChange={(e) => setUserDraft({ ...userDraft, name: e.target.value })} /></div>
                    <div className="grid grid-cols-2 gap-4">
                      <div className="space-y-2"><Label>Username</Label><Input value={userDraft.username ?? ""} onChange={(e) => setUserDraft({ ...userDraft, username: e.target.value })} /></div>
                      <div className="space-y-2">
                        <Label>Role</Label>
                        <Select value={userDraft.role ?? "Coordinator"} onValueChange={(v) => setUserDraft({ ...userDraft, role: v as LabUser["role"] })}>
                          <SelectTrigger><SelectValue /></SelectTrigger>
                          <SelectContent>
                            {(["Owner", "Manager", "Coordinator", "Technician"] as const).map((r) => (
                              <SelectItem key={r} value={r}>{r}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    <div className="space-y-2"><Label>Email</Label><Input type="email" value={userDraft.email ?? ""} onChange={(e) => setUserDraft({ ...userDraft, email: e.target.value })} /></div>
                    <div className="space-y-2"><Label>Password</Label><Input type="password" minLength={10} placeholder="Minimum 10 characters" value={userDraft.password ?? ""} onChange={(e) => setUserDraft({ ...userDraft, password: e.target.value })} /></div>
                  </div>
                  <DialogFooter className="mt-6">
                    <Button onClick={addUser} className="w-full sm:w-auto">Create user</Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead className="bg-muted/30">
                    <tr className="border-b border-border">
                      {["Name", "Username", "Email", "Role", "Password", ""].map((h) => (
                        <th key={h} className="text-left px-3.5 py-2 text-xs font-semibold text-muted-foreground">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {users.map((u) => (
                      <tr key={u.id} className="hover:bg-muted/10 transition-colors">
                        <td className="px-3.5 py-1.5 text-[11px] font-bold text-foreground">{u.name}</td>
                        <td className="px-3.5 py-1.5 text-[11px] text-muted-foreground">{u.username}</td>
                        <td className="px-3.5 py-1.5 text-[11px] text-muted-foreground">{u.email}</td>
                        <td className="px-3.5 py-1.5">
                          <Badge variant="outline" className="font-normal border-border text-muted-foreground scale-90 origin-left text-[10px] px-1.5 py-0.5">{u.role}</Badge>
                        </td>
                        <td className="px-3.5 py-1.5">
                          <span className="text-[10px] text-muted-foreground">Password set by the user via emailed link</span>
                        </td>
                        <td className="px-3.5 py-1.5 text-right">
                          {u.role !== "Owner" && (
                            <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground hover:text-destructive" onClick={() => removeUser(u.id)}>
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>}

        {/* Allocated Price List Modal */}
        <ClientPriceListModal
          open={priceListOpen}
          onClose={() => setPriceListOpen(false)}
          clientName={displayProfile.company}
          rowsByFlow={priceListByFlow}
          onRefresh={handleRefreshPriceList}
          refreshing={refreshingPriceList}
        />
      </div>
    
  );
}

function Detail({ icon, label, value }: { icon?: React.ReactNode; label: string; value: string | number }) {
  return (
    <div>
      <p className="text-[10px] font-semibold text-muted-foreground tracking-wide flex items-center gap-1 leading-none">{icon}{label}</p>
      <p className="text-[12px] font-normal text-foreground mt-1">{value || "—"}</p>
    </div>
  );
}
