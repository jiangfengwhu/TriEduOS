//go:build !race

package service

import "time"

const benchDetectBatch900MaxMedian = 50 * time.Millisecond
