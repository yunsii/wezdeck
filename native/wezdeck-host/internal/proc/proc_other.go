//go:build !linux && !darwin

package proc

func children(int) ([]int, error) { return nil, ErrUnsupported }
func comm(int) (string, error)    { return "", ErrUnsupported }
func argv(int) ([]string, error)  { return nil, ErrUnsupported }
func cwds() ([]string, error)     { return nil, ErrUnsupported }
