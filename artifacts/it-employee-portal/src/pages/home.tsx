import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { ShieldCheck, Server, Clock, Users, ArrowRight } from "lucide-react";
import { useGetBranding } from "@workspace/api-client-react";
import { logoHomeClass } from "@/lib/logo-size";

export default function Home() {
  const { data: branding } = useGetBranding();
  const logoSizeClass = logoHomeClass(branding?.logoSize);
  return (
    <div className="min-h-[100dvh] flex flex-col bg-gray-50 text-gray-900">
      <header className="px-6 py-4 flex items-center justify-between border-b border-gray-200 bg-white">
        <div className="flex items-center gap-2 font-bold text-xl text-primary">
          {branding?.logoDataUrl ? (
            <img src={branding.logoDataUrl} alt="Logo" className={`${logoSizeClass} rounded object-contain bg-white`} />
          ) : (
            <div className={`${logoSizeClass} rounded bg-primary flex items-center justify-center text-white`}>
              IT
            </div>
          )}
          My IT Assistance
        </div>
        <div className="flex items-center gap-4">
          <Link href="/sign-in" className="text-sm font-medium hover:text-primary">
            Sign In
          </Link>
          <Link href="/sign-up">
            <Button>Get Started</Button>
          </Link>
        </div>
      </header>

      <main className="flex-1 flex flex-col items-center justify-center text-center px-4 py-20">
        <div className="max-w-3xl mx-auto space-y-8">
          <h1 className="text-5xl sm:text-6xl font-extrabold tracking-tight text-gray-900">
            The operational cockpit for <span className="text-primary">IT Services</span>.
          </h1>
          <p className="text-xl text-gray-600 max-w-2xl mx-auto">
            Manage tickets, clients, assets, and team operations all in one tight, accountable workspace. Built for speed and clarity.
          </p>
          <div className="pt-4">
            <Link href="/sign-in">
              <Button size="lg" className="h-12 px-8 text-base">
                Enter Portal <ArrowRight className="ml-2 h-4 w-4" />
              </Button>
            </Link>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-8 mt-32 max-w-5xl mx-auto text-left">
          <div className="p-6 bg-white rounded-xl shadow-sm border border-gray-100">
            <ShieldCheck className="h-10 w-10 text-primary mb-4" />
            <h3 className="font-semibold text-lg mb-2">Ticket Triage</h3>
            <p className="text-gray-600 text-sm">Lightning fast ticket resolution with automated routing and SLAs.</p>
          </div>
          <div className="p-6 bg-white rounded-xl shadow-sm border border-gray-100">
            <Users className="h-10 w-10 text-primary mb-4" />
            <h3 className="font-semibold text-lg mb-2">Client Vaults</h3>
            <p className="text-gray-600 text-sm">Secure storage for client passwords, configs, and assets.</p>
          </div>
          <div className="p-6 bg-white rounded-xl shadow-sm border border-gray-100">
            <Clock className="h-10 w-10 text-primary mb-4" />
            <h3 className="font-semibold text-lg mb-2">Time Tracking</h3>
            <p className="text-gray-600 text-sm">Integrated clock-in and billable hour tracking on every task.</p>
          </div>
          <div className="p-6 bg-white rounded-xl shadow-sm border border-gray-100">
            <Server className="h-10 w-10 text-primary mb-4" />
            <h3 className="font-semibold text-lg mb-2">Asset Management</h3>
            <p className="text-gray-600 text-sm">Track hardware lifecycle from procurement to retirement.</p>
          </div>
        </div>
      </main>

      <footer className="py-8 text-center text-gray-500 text-sm border-t border-gray-200 bg-white">
        © {new Date().getFullYear()} My IT Assistance. All rights reserved.
      </footer>
    </div>
  );
}