package handler

import (
	"testing"
)

func TestParseUnreadOnlyQuery(t *testing.T) {
	cases := []struct {
		raw  string
		want bool
	}{
		{"", false},
		{"0", false},
		{"false", false},
		{"no", false},
		{"1", true},
		{"true", true},
		{"TRUE", true},
		{" True ", true},
		{" 1 ", true},
	}

	for _, tc := range cases {
		if got := parseUnreadOnlyQuery(tc.raw); got != tc.want {
			t.Fatalf("parseUnreadOnlyQuery(%q) = %v, want %v", tc.raw, got, tc.want)
		}
	}
}
