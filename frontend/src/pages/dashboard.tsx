import { Card, CardBody, CardHeader } from "@heroui/card";
import { Chip } from "@heroui/chip";
import { useQuery } from "@tanstack/react-query";

import DefaultLayout from "@/layouts/default";
import {
  getDashboardStats,
  getLoads,
  getProcessedEmails,
  getStatusUpdates,
  type Load,
  type ProcessedEmail,
  type StatusUpdate,
} from "@/lib/api";

function StatCard({
  title,
  value,
  subtitle,
  icon,
}: {
  title: string;
  value: string | number;
  subtitle?: string;
  icon?: React.ReactNode;
}) {
  return (
    <Card className="border border-default-200">
      <CardBody className="p-6">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm text-default-600 mb-1">{title}</p>
            <p className="text-3xl font-bold">{value}</p>
            {subtitle && (
              <p className="text-xs text-default-500 mt-1">{subtitle}</p>
            )}
          </div>
          {icon && <div className="text-4xl text-default-400">{icon}</div>}
        </div>
      </CardBody>
    </Card>
  );
}

function LoadsTable({ loads }: { loads: Load[] }) {
  const getStatusColor = (
    status: string
  ): "success" | "warning" | "danger" | "default" => {
    const statusColors: Record<
      string,
      "success" | "warning" | "danger" | "default"
    > = {
      Created: "default",
      Dispatched: "default",
      "Picked Up": "warning",
      "In Transit": "warning",
      "At Delivery": "warning",
      Delivered: "success",
      Delayed: "danger",
      Exception: "danger",
      Cancelled: "danger",
    };

    return statusColors[status] || "default";
  };

  return (
    <Card className="border border-default-200">
      <CardHeader className="px-6 py-4 border-b border-default-200">
        <h2 className="text-lg font-semibold">Recent Loads</h2>
      </CardHeader>
      <CardBody className="p-0">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-default-50">
              <tr>
                <th className="px-6 py-3 text-left text-xs font-medium text-default-600 uppercase tracking-wider">
                  Load ID
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-default-600 uppercase tracking-wider">
                  Equipment
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-default-600 uppercase tracking-wider">
                  Rate
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-default-600 uppercase tracking-wider">
                  Stops
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-default-600 uppercase tracking-wider">
                  Status
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-default-600 uppercase tracking-wider">
                  Created
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-default-200">
              {loads.length === 0 ? (
                <tr>
                  <td
                    className="px-6 py-8 text-center text-default-500"
                    colSpan={6}
                  >
                    No loads found
                  </td>
                </tr>
              ) : (
                loads.map((load) => (
                  <tr key={load._id} className="hover:bg-default-50">
                    <td className="px-6 py-4 whitespace-nowrap">
                      <span className="font-mono font-semibold">
                        {load.loadId}
                      </span>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div>
                        <div className="text-sm font-medium">
                          {load.equipmentType}
                        </div>
                        {load.equipmentSize && (
                          <div className="text-xs text-default-500">
                            {load.equipmentSize}
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      {load.carrierRate || "-"}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      {load.loadStops.length} stop
                      {load.loadStops.length !== 1 ? "s" : ""}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <Chip
                        color={getStatusColor(load.status)}
                        size="sm"
                        variant="flat"
                      >
                        {load.status}
                      </Chip>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-default-500">
                      {new Date(load.createdAt).toLocaleDateString()}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </CardBody>
    </Card>
  );
}

function ActivityFeed({
  updates,
  emails,
}: {
  updates: StatusUpdate[];
  emails: ProcessedEmail[];
}) {
  const activities = [
    ...updates.slice(0, 5).map((update) => ({
      type: "status_update" as const,
      id: update._id,
      title: `Status updated for ${update.loadId}`,
      description: `Changed to ${update.status}`,
      timestamp: update.createdAt,
    })),
    ...emails.slice(0, 5).map((email) => ({
      type: "email" as const,
      id: email._id,
      title: email.subject || "Email processed",
      description: email.snippet?.substring(0, 100) || "No description",
      timestamp: email.processedAt,
    })),
  ]
    .sort(
      (a, b) =>
        new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
    )
    .slice(0, 10);

  return (
    <Card className="border border-default-200">
      <CardHeader className="px-6 py-4 border-b border-default-200">
        <h2 className="text-lg font-semibold">Recent Activity</h2>
      </CardHeader>
      <CardBody className="p-0">
        <div className="divide-y divide-default-200">
          {activities.length === 0 ? (
            <div className="px-6 py-8 text-center text-default-500">
              No recent activity
            </div>
          ) : (
            activities.map((activity) => (
              <div key={activity.id} className="px-6 py-4 hover:bg-default-50">
                <div className="flex items-start justify-between">
                  <div className="flex-1">
                    <p className="text-sm font-medium">{activity.title}</p>
                    <p className="text-xs text-default-500 mt-1">
                      {activity.description}
                    </p>
                  </div>
                  <span className="text-xs text-default-400 ml-4">
                    {new Date(activity.timestamp).toLocaleString()}
                  </span>
                </div>
              </div>
            ))
          )}
        </div>
      </CardBody>
    </Card>
  );
}

export default function DashboardPage() {
  const { data: stats, isLoading: statsLoading } = useQuery({
    queryKey: ["dashboard", "stats"],
    queryFn: getDashboardStats,
  });

  const { data: loads, isLoading: loadsLoading } = useQuery({
    queryKey: ["loads", { limit: 10 }],
    queryFn: () => getLoads({ limit: 10 }),
  });

  const { data: statusUpdates, isLoading: updatesLoading } = useQuery({
    queryKey: ["status-updates", { limit: 5 }],
    queryFn: () => getStatusUpdates({ limit: 5 }),
  });

  const { data: processedEmails, isLoading: emailsLoading } = useQuery({
    queryKey: ["processed-emails", { limit: 5 }],
    queryFn: () => getProcessedEmails({ limit: 5 }),
  });

  const isLoading =
    statsLoading || loadsLoading || updatesLoading || emailsLoading;

  if (isLoading) {
    return (
      <DefaultLayout>
        <div className="flex items-center justify-center min-h-[400px]">
          <div className="text-center">
            <div className="mx-auto mb-4 h-12 w-12 animate-spin rounded-full border-b-2 border-primary" />
            <p className="text-default-600">Loading dashboard...</p>
          </div>
        </div>
      </DefaultLayout>
    );
  }

  return (
    <DefaultLayout>
      <div className="container mx-auto px-4 py-8 max-w-7xl">
        <div className="mb-8">
          <h1 className="text-3xl font-bold mb-2">Dashboard</h1>
          <p className="text-default-600">
            Overview of your logistics operations and email processing
          </p>
        </div>

        {/* Stats Grid */}
        <div className="mb-8 grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-4">
          <StatCard
            icon="📦"
            subtitle={`${stats?.activeLoads || 0} active`}
            title="Total Loads"
            value={stats?.totalLoads || 0}
          />
          <StatCard
            icon="📧"
            title="Processed Emails"
            value={stats?.totalProcessedEmails || 0}
          />
          <StatCard
            icon="🔄"
            title="Status Updates"
            value={stats?.totalStatusUpdates || 0}
          />
          <StatCard
            icon="✅"
            title="PODs Processed"
            value={stats?.totalPODs || 0}
          />
        </div>

        {/* Status Breakdown */}
        {stats?.loadsByStatus && stats.loadsByStatus.length > 0 && (
          <Card className="mb-8 border border-default-200">
            <CardHeader className="border-b border-default-200 px-6 py-4">
              <h2 className="text-lg font-semibold">Loads by Status</h2>
            </CardHeader>
            <CardBody className="p-6">
              <div className="flex flex-wrap gap-3">
                {stats.loadsByStatus.map(
                  (item: { status: string; count: number }) => (
                    <Chip
                      key={item.status}
                      className="px-4 py-2"
                      size="lg"
                      variant="flat"
                    >
                      <span className="mr-2 font-semibold">{item.status}:</span>
                      <span>{item.count}</span>
                    </Chip>
                  )
                )}
              </div>
            </CardBody>
          </Card>
        )}

        {/* Main Content Grid */}
        <div className="mb-8 grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="lg:col-span-2">
            <LoadsTable loads={loads || []} />
          </div>
          <div>
            <ActivityFeed
              emails={processedEmails || []}
              updates={statusUpdates || []}
            />
          </div>
        </div>
      </div>
    </DefaultLayout>
  );
}
