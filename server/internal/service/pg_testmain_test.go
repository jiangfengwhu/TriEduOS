package service

import (
	"os"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
)

func TestMain(m *testing.M) {
	os.Exit(db.RunWithPackageTestSchema("service", m.Run))
}
