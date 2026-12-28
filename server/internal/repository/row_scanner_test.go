package repository

import (
	"fmt"
	"reflect"
)

type fakeRowScanner struct {
	values []any
	err    error
}

func (f fakeRowScanner) Scan(dest ...any) error {
	if f.err != nil {
		return f.err
	}
	if len(dest) != len(f.values) {
		return fmt.Errorf("fakeRowScanner: column count mismatch: got %d dests, want %d values", len(dest), len(f.values))
	}
	for i, d := range dest {
		dv := reflect.ValueOf(d)
		if dv.Kind() != reflect.Pointer || dv.IsNil() {
			return fmt.Errorf("fakeRowScanner: dest[%d] is not a non-nil pointer (%T)", i, d)
		}
		target := dv.Elem()
		val := f.values[i]
		if val == nil {
			target.Set(reflect.Zero(target.Type()))
			continue
		}
		vv := reflect.ValueOf(val)
		if !vv.Type().AssignableTo(target.Type()) {
			return fmt.Errorf("fakeRowScanner: cannot assign %T to dest[%d] (%s)", val, i, target.Type())
		}
		target.Set(vv)
	}
	return nil
}
