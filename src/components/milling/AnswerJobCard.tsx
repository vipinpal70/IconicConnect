"use client"

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/src/components/ui/card";
import { Button } from "@/src/components/ui/button";
import { Label } from "@/src/components/ui/label";
import { Textarea } from "@/src/components/ui/textarea";

/** A centre accepts a job before working on it, or refuses it with a reason. */
export function AnswerJobCard({ caseId, leg, onAnswered }: {
  caseId: string;
  leg: "design" | "milling";
  onAnswered: (accepted: boolean) => void;
}) {
  const [refusing, setRefusing] = useState(false);
  const [reason, setReason] = useState("");

  const answer = useMutation({
    mutationFn: async (accept: boolean) => {
      const res = await fetch(`/api/milling/cases/${caseId}/respond`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leg, accept, reason: accept ? undefined : reason.trim() }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Failed to save your answer");
      return accept;
    },
    onSuccess: (accepted) => {
      toast.success(accepted ? "Job accepted" : "Job refused. Iconic has been told.");
      onAnswered(accepted);
    },
    onError: (err: Error) => toast.error(err.message),
  });

  return (
    <Card className="shadow-card border-amber-300 bg-amber-50/50">
      <CardHeader className="pb-2">
        <CardTitle className="text-base">New {leg} job: accept or refuse</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">Check the files and details below. Please answer within 24 hours.</p>
        {refusing ? (
          <div className="space-y-2">
            <Label htmlFor="refuse-reason">Why can&apos;t you take this job? *</Label>
            <Textarea id="refuse-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} autoFocus />
            <div className="flex gap-2">
              <Button variant="destructive" disabled={!reason.trim() || answer.isPending} onClick={() => answer.mutate(false)}>
                {answer.isPending ? "Saving…" : "Refuse job"}
              </Button>
              <Button variant="outline" disabled={answer.isPending} onClick={() => setRefusing(false)}>Back</Button>
            </div>
          </div>
        ) : (
          <div className="flex gap-2">
            <Button disabled={answer.isPending} onClick={() => answer.mutate(true)}>{answer.isPending ? "Saving…" : "Accept job"}</Button>
            <Button variant="outline" disabled={answer.isPending} onClick={() => setRefusing(true)}>Refuse…</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
