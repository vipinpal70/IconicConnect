"use client"

import * as React from "react"
import { useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { UserPlus, Mail, Shield, Copy, CheckCircle2, RefreshCw, X, KeyRound, AlertTriangle } from "lucide-react"
import { toast } from "sonner"
import { COUNTRY_CODES, formatPhoneForStorage, validateNationalPhone } from "@/src/lib/phone"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/src/components/ui/dialog"
import { Button } from "@/src/components/ui/button"
import { Input } from "@/src/components/ui/input"
import { Label } from "@/src/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/src/components/ui/select"

const ROLES = [
  { id: 'admin', name: 'Admin' },
  { id: 'qc', name: 'QC' },
  { id: 'account_manager', name: 'Account Manager' },
  { id: 'designer', name: 'Designer' },
  { id: 'consultant', name: 'Consultant' },
]

interface AddMemberModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function AddMemberModal({ open, onOpenChange }: AddMemberModalProps) {
  const queryClient = useQueryClient()
  const [formData, setFormData] = useState({
    fullName: '',
    email: '',
    phone: '',
    password: '',
    role: '',
    userType: '', // derived from role
  })
  const [countryCode, setCountryCode] = useState('+91')
  const [generatedPass, setGeneratedPass] = useState<string | null>(null)
  const [emailFailed, setEmailFailed] = useState(false)

  // Derived userType based on role
  const handleRoleChange = (role: string) => {
    // All team members are now admin_portal users
    setFormData(prev => ({ ...prev, role, userType: 'admin_portal' }))
  }

  const mutation = useMutation({
    mutationFn: async (data: typeof formData) => {
      const res = await fetch('/api/admin/members', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...data,
          phone: data.phone ? formatPhoneForStorage(countryCode, data.phone) : undefined,
        }),
      })

      if (!res.ok) {
        const err = await res.json()
        const error = new Error(err.error || 'Failed to add member') as Error & { isDuplicate?: boolean }
        error.isDuplicate = res.status === 409
        throw error
      }
      return res.json()
    },
    onSuccess: (data: { emailQueued?: boolean }) => {
      const failed = data.emailQueued === false
      setEmailFailed(failed)
      if (failed) {
        toast.warning("Member added, but the credentials email couldn't be sent — share the password manually.")
      } else {
        toast.success('Member added successfully!')
      }
      setGeneratedPass(formData.password)
      queryClient.invalidateQueries({ queryKey: ['members'] })
    },
    onError: (err: Error & { isDuplicate?: boolean }) => {
      if (err.isDuplicate) {
        toast.warning(err.message)
      } else {
        toast.error(err.message)
      }
    },
  })

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!formData.fullName || !formData.email || !formData.password || !formData.role) {
      toast.error('Please fill all fields')
      return
    }
    const phoneError = formData.phone ? validateNationalPhone(countryCode, formData.phone) : null
    if (phoneError) {
      toast.error(phoneError)
      return
    }
    mutation.mutate(formData)
  }

  const generateRandomPassword = () => {
    const pass = Math.random().toString(36).slice(-10) + "!"
    setFormData(prev => ({ ...prev, password: pass }))
  }

  const resetForm = () => {
    setFormData({ fullName: '', email: '', phone: '', password: '', role: '', userType: '' })
    setCountryCode('+91')
    setGeneratedPass(null)
    setEmailFailed(false)
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={(val) => { if (!mutation.isPending) onOpenChange(val) }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <UserPlus className="w-5 h-5 text-primary" />
            Add New Member
          </DialogTitle>
        </DialogHeader>

        {generatedPass ? (
          <div className="space-y-6 py-4">
            <div className={`border rounded-xl p-6 text-center space-y-4 ${emailFailed ? "bg-amber-50 border-amber-200" : "bg-primary/5 border-primary/10"}`}>
              <div className="w-12 h-12 bg-white rounded-full flex items-center justify-center mx-auto shadow-sm">
                {emailFailed ? <AlertTriangle className="w-6 h-6 text-amber-600" /> : <CheckCircle2 className="w-6 h-6 text-green-500" />}
              </div>
              <div>
                <h3 className="font-semibold text-foreground">{emailFailed ? "Member Onboarded — Email Not Sent" : "Member Onboarded!"}</h3>
                <p className="text-sm text-muted-foreground mt-1">
                  {emailFailed
                    ? <>We couldn&apos;t email the credentials to <span className="font-medium text-foreground">{formData.email}</span> — share the password below with them directly.</>
                    : <>Credentials have been sent to <span className="font-medium text-foreground">{formData.email}</span></>}
                </p>
              </div>
              <div className="bg-white border border-border rounded-lg p-3 flex items-center justify-between">
                <code className="text-sm font-mono font-bold text-primary">{generatedPass}</code>
                <Button variant="ghost" size="sm" onClick={() => {
                  navigator.clipboard.writeText(generatedPass)
                  toast.success('Password copied')
                }}>
                  <Copy className="w-4 h-4" />
                </Button>
              </div>
            </div>
            <Button className="w-full" onClick={resetForm}>Done</Button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4 py-4">
            <div className="space-y-2">
              <Label>Full Name</Label>
              <Input
                placeholder="e.g. John Doe"
                value={formData.fullName}
                onChange={e => setFormData(p => ({ ...p, fullName: e.target.value }))}
                required
              />
            </div>
            <div className="space-y-2">
              <Label>Email Address</Label>
              <Input
                type="email"
                placeholder="john@example.com"
                value={formData.email}
                onChange={e => setFormData(p => ({ ...p, email: e.target.value }))}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="member-phone">Phone Number (optional)</Label>
              <div className="flex gap-2">
                <select
                  aria-label="Country code"
                  value={countryCode}
                  onChange={e => setCountryCode(e.target.value)}
                  className="px-3 border border-input rounded-md bg-background text-xs max-w-[110px]"
                >
                  {COUNTRY_CODES.map((entry) => (
                    <option key={`${entry.code}-${entry.label}`} value={entry.code}>
                      {entry.code} {entry.label}
                    </option>
                  ))}
                </select>
                <Input
                  id="member-phone"
                  type="tel"
                  inputMode="numeric"
                  className="flex-1"
                  placeholder={countryCode === '+91' ? '10 digit mobile number' : 'Phone number'}
                  maxLength={countryCode === '+91' ? 10 : 15}
                  value={formData.phone}
                  onChange={e => setFormData(p => ({ ...p, phone: e.target.value.replace(/\D/g, '') }))}
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Role</Label>
                <Select onValueChange={handleRoleChange} value={formData.role}>
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="Select role" />
                  </SelectTrigger>
                  <SelectContent className="bg-[#197554] border border-[#1e8c65] text-white shadow-2xl">
                    {ROLES.map(r => (
                      <SelectItem key={r.id} value={r.id} className="focus:bg-[#2eb87f] opacity-90 focus:text-white cursor-pointer">
                        {r.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Password</Label>
                <div className="flex gap-2">
                  <Input
                    type="text"
                    placeholder="Password"
                    className="flex-1"
                    value={formData.password}
                    onChange={e => setFormData(p => ({ ...p, password: e.target.value }))}
                    required
                  />
                  <Button type="button" variant="outline" size="icon" className="shrink-0" onClick={generateRandomPassword} title="Generate random password">
                    <RefreshCw className="w-4 h-4" />
                  </Button>
                </div>
              </div>
            </div>

            <DialogFooter className="pt-4">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={mutation.isPending}>
                Cancel
              </Button>
              <Button type="submit" disabled={mutation.isPending}>
                {mutation.isPending ? 'Adding...' : 'Add Member'}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
