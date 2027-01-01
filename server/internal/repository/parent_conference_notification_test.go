package repository

import "testing"

func TestIsCategoryEnabled_ConferenceAllowedByDefault(t *testing.T) {
	defaultPref := userNotifPrefRow{
		enableGrade:        1,
		enableAssignment:   1,
		enableAnnouncement: 1,
		enableAttendance:   1,
		enableMessage:      1,
		enableAgent:        1,
	}
	if !isCategoryEnabled(defaultPref, "conference") {
		t.Fatalf("expected conference category to be enabled under default preferences")
	}

	// 即使用户关闭其他显式偏好开关，本期未单独新增家长会开关字段，conference 仍默认允许派发
	allDisabledPref := userNotifPrefRow{}
	if !isCategoryEnabled(allDisabledPref, "conference") {
		t.Fatalf("expected conference category to remain enabled without dedicated preference toggle")
	}
}
