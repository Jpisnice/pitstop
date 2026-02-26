import { createFileRoute } from '@tanstack/react-router'
import { LoginSignUp } from '@/components/LoginSignUp'

export const Route = createFileRoute('/demo/better-auth')({
  component: LoginSignUp,
})
