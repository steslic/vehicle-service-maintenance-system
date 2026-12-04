import { notFound } from "next/navigation";
import { isRecordResource } from "@/lib/record-contract";
import { RecordDetailApp } from "@/components/record-detail";

export default async function RecordPage({ params }: { params: Promise<{ resource: string; recordId: string }> }) {
  const { resource, recordId } = await params;
  if (!isRecordResource(resource) || !/^[1-9][0-9]{0,9}$/.test(recordId) || Number(recordId) > 2147483647) notFound();
  return <RecordDetailApp key={`${resource}:${recordId}`} resource={resource} recordId={Number(recordId)} />;
}
