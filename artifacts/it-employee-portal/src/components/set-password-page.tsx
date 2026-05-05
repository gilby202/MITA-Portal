import { useState } from "react";
import { Eye, EyeOff, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useQueryClient } from "@tanstack/react-query";
import { setPortalPassword, getGetSessionQueryKey } from "@workspace/api-client-react";

export function SetPasswordPage() {
  const queryClient = useQueryClient();
  const [newPassword, setNewPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (newPassword.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (newPassword !== confirm) {
      setError("Passwords do not match.");
      return;
    }
    setIsLoading(true);
    try {
      await setPortalPassword({ password: newPassword, confirmPassword: newPassword });
      await queryClient.invalidateQueries({ queryKey: getGetSessionQueryKey() });
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div
      className="flex min-h-[100dvh] flex-col items-center justify-center gap-6 bg-cover bg-center bg-no-repeat px-4 py-8"
      style={{ backgroundImage: `url('${import.meta.env.BASE_URL}bg-tech.png')` }}
    >
      <div className="fixed inset-0 bg-black/40 pointer-events-none" />
      <div className="relative w-full max-w-md">
        <div className="rounded-lg bg-white shadow-lg border border-gray-200 p-8">
          <div className="flex items-center gap-3 mb-2">
            <ShieldCheck className="h-6 w-6 text-primary" />
            <h1 className="text-xl font-semibold text-gray-900">Create your password</h1>
          </div>
          <p className="text-sm text-gray-500 mb-6">
            Your admin set up this account with a temporary password. Create a permanent password to use for all future logins.
          </p>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="set-new-password" className="text-sm font-medium text-gray-700">
                New password
              </Label>
              <div className="relative">
                <Input
                  id="set-new-password"
                  type={showNew ? "text" : "password"}
                  autoComplete="new-password"
                  placeholder="At least 8 characters"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  required
                  className="border-gray-300 bg-gray-100 text-gray-900 placeholder:text-gray-400 focus:border-blue-500 pr-10"
                />
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setShowNew((v) => !v)}
                  className="absolute inset-y-0 right-0 flex items-center px-3 text-gray-400 hover:text-gray-600"
                  aria-label={showNew ? "Hide password" : "Show password"}
                >
                  {showNew ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="set-confirm-password" className="text-sm font-medium text-gray-700">
                Confirm password
              </Label>
              <div className="relative">
                <Input
                  id="set-confirm-password"
                  type={showConfirm ? "text" : "password"}
                  autoComplete="new-password"
                  placeholder="Re-enter your password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  required
                  className="border-gray-300 bg-gray-100 text-gray-900 placeholder:text-gray-400 focus:border-blue-500 pr-10"
                />
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setShowConfirm((v) => !v)}
                  className="absolute inset-y-0 right-0 flex items-center px-3 text-gray-400 hover:text-gray-600"
                  aria-label={showConfirm ? "Hide password" : "Show password"}
                >
                  {showConfirm ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>
            {error && (
              <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2">
                {error}
              </p>
            )}
            <Button
              type="submit"
              className="w-full bg-primary hover:bg-primary/90 text-white"
              disabled={isLoading}
              data-testid="button-set-password-submit"
            >
              <ShieldCheck className="h-4 w-4 mr-2" />
              {isLoading ? "Saving…" : "Set password & continue"}
            </Button>
          </form>
        </div>
      </div>
    </div>
  );
}
