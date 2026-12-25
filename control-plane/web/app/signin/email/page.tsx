import { plans } from "../../../lib/services.server";
import { EmailLinkForm } from "./email-link-form";

export const dynamic = "error";

export default async function EmailLinkSignIn() {
  return <EmailLinkForm plans={await plans()} />;
}
