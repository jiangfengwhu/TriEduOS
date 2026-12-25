//go:build race

package service

import "time"

// Under -race with parallel package execution, instrumentation and CPU contention
// add ~5-10x overhead compared to non-race execution.
const benchDetectBatch900MaxMedian = 250 * time.Millisecond
