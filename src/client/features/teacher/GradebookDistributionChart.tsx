import { BarChart, ChartContainer, type ChartConfig } from "@/components/ui/chart";

const CHART_CONFIG: ChartConfig = {
  count: { label: "人数", color: "var(--ll-ink-you)" },
};

export interface GradebookDistributionChartProps {
  data: Array<{ band: string; count: number }>;
  integerAxis?: boolean;
}

export default function GradebookDistributionChart({
  data,
  integerAxis = true,
}: GradebookDistributionChartProps) {
  return (
    <ChartContainer config={CHART_CONFIG} className="h-56 w-full">
      <BarChart
        data={data}
        xKey="band"
        series={["count"]}
        integerAxis={integerAxis}
        showValues
        showGrid
        label="班级成绩分数段分布"
      />
    </ChartContainer>
  );
}
