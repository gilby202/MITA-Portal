import { useState } from "react";
import { Eye, EyeOff, LogIn } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { tempLogin } from "@workspace/api-client-react";

interface Props {
  companyCode: string;
  onSuccess: () => void;
}

export function TempPasswordSignIn({ companyCode, onSuccess }: Props) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsLoading(true);
    try {
      await tempLogin({ email: email.trim(), password, companyCode });
      onSuccess();
    } catch {
      setError("Invalid email or password. Please check your credentials and try again.");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="tmp-email" className="text-sm font-medium text-slate-300">
          Email address
        </Label>
        <Input
          id="tmp-email"
          type="email"
          autoComplete="email"
          placeholder="you@company.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          className="bg-white/10 border-white/15 text-white placeholder:text-slate-500 focus:border-blue-400 focus-visible:ring-0 focus-visible:ring-offset-0"
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="tmp-password" className="text-sm font-medium text-slate-300">
          Password
        </Label>
        <div className="relative">
          <Input
            id="tmp-password"
            type={showPassword ? "text" : "password"}
            autoComplete="current-password"
            placeholder="Enter your password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            className="bg-white/10 border-white/15 text-white placeholder:text-slate-500 focus:border-blue-400 focus-visible:ring-0 focus-visible:ring-offset-0 pr-10"
          />
          <button
            type="button"
            tabIndex={-1}
            onClick={() => setShowPassword((v) => !v)}
            className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-200"
            aria-label={showPassword ? "Hide password" : "Show password"}
          >
            {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {error && (
        <p
          data-testid="error-temp-login"
          className="text-sm text-red-400 bg-red-950/50 border border-red-800/50 rounded px-3 py-2"
        >
          {error}
        </p>
      )}

      <Button
        type="submit"
        className="w-full bg-slate-700 hover:bg-slate-600 text-white border border-slate-600"
        disabled={isLoading}
      >
        <LogIn className="h-4 w-4 mr-2" />
        {isLoading ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}
