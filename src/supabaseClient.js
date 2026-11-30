import { createClient } from '@supabase/supabase-js'

const SUPABASE_URL = "https://cawdfbpzhbolhvbwnanm.supabase.co"
const SUPABASE_ANON_KEY = "sb_publishable_d_q6DQzm6a-r29G_3fZYAg_g96Gzzdx" // Get this from your Supabase Project Settings -> API

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY)