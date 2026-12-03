# Vercel and Supabase deployment

The storefront and seller dashboard share a Supabase product, customer, and order database. Customers must sign in before browsing, checking out, tracking orders, or viewing order history. Seller API routes require a Supabase Auth account whose user ID matches `SELLER_USER_ID`.

## Set up Supabase

1. Create a Supabase project and run [`supabase/schema.sql`](./supabase/schema.sql) in the SQL Editor. It creates the tables, an atomic stock-checking order function, sample products, and the public `product-images` bucket for catalog photos. For an existing project, run the updated script again to add the order payment-method field and refresh the order function.
2. In Authentication, create the seller account and copy its user ID. Allow customer sign-ups and enable the Email provider with email confirmations. Customers create a separate Nasreen Fashion password; never ask for or store a customer's Gmail password. Customer accounts cannot access seller APIs; those still require the seller's exact user ID.
3. Configure the Supabase Site URL for the Vercel domain. Set `CUSTOMER_REDIRECT_URL` to the customer login page (for example, `https://your-domain.example/customer/login.html`) and add that exact URL to Supabase's allowed redirect URLs for signup confirmation and password recovery.

## Deploy on Vercel

From this project directory, run `npx vercel` and follow the prompts to link or create your Vercel project. Add these environment variables in the Vercel project settings for every deployment environment:

| Variable | Value |
| --- | --- |
| `SUPABASE_URL` | Project URL from Supabase API settings |
| `SUPABASE_ANON_KEY` | Supabase publishable/anon key |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service-role key; keep server-side only |
| `SELLER_USER_ID` | ID of the seller Auth account |
| `CUSTOMER_REDIRECT_URL` | Customer signup-confirmation and password-recovery callback; must be allowed by Supabase Auth |

Then run `npx vercel --prod` to publish. Do not put these values in source files or expose the service-role key in browser code.

## Checkout behavior

Checkout records a `Pending` order and reserves the products' stock atomically. Cash on delivery is the only active customer checkout method; the order records this choice for the seller. Online card/UPI payments and bank transfers remain unavailable until a payment provider is integrated and transfer instructions are configured. Customers can check an order's status on the storefront with its number and checkout email. Sellers can update orders to `Pending`, `Paid`, or `Shipped` from the seller dashboard's Orders page; these are order statuses, not carrier tracking numbers. The current local `sales.db` is deliberately excluded from deployment; the hosted database starts with the sample products from the schema script.

Customers create an account or sign in with their verified email and a Nasreen Fashion password at `/customer/login.html`. A persistent Supabase session keeps them signed in between visits until they sign out or the session expires. The site stores account and order records in Supabase, not Gmail; the customer's Gmail password is never collected. After sign-in, customers can see order IDs/statuses, checkout, and track their own orders. For local testing, set `CUSTOMER_REDIRECT_URL` to `http://127.0.0.1:8000/customer/login.html` and allow that exact URL in Supabase Auth; without Supabase Auth configuration, local customer sign-in reports that it is unavailable.

Product photos can be uploaded from the seller dashboard as JPG, PNG, or WebP files up to 3 MB. Local development saves them under `customer/uploads/`; Vercel uploads them to the Supabase Storage bucket.
