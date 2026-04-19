import { useParams, Link } from "wouter";
import { useGetClient } from "@workspace/api-client-react";
import { Skeleton } from "@/components/ui/skeleton";
import { ArrowLeft } from "lucide-react";

export default function ClientDetail() {
  const { id } = useParams<{ id: string }>();
  const { data: client, isLoading } = useGetClient(id || "");

  if (isLoading) return <div className="p-8"><Skeleton className="h-64 w-full" /></div>;
  if (!client) return <div>Client not found</div>;

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      <div>
        <Link href="/clients" className="inline-flex items-center text-sm text-gray-500 hover:text-gray-900 dark:hover:text-gray-100 mb-4">
          <ArrowLeft className="mr-1 h-4 w-4" /> Back to clients
        </Link>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-gray-900 dark:text-white">
              {client.businessName}
            </h1>
            <p className="text-sm text-gray-500">{client.mainContact} • {client.phone}</p>
          </div>
        </div>
      </div>
      <div className="bg-white dark:bg-gray-950 p-6 rounded-xl border border-gray-200">
        Placeholder for client details, vault, notes, devices.
      </div>
    </div>
  );
}